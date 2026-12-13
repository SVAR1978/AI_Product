import { createHash } from 'node:crypto';
import { embeddingVectors, relatedOutputSchema, type EmbeddingProvider } from '@agent/ai';
import { knowledgeResults, type knowledgeQuery, type knowledgeKind } from '@agent/contracts';
import type { Prisma, PrismaClient } from '@agent/database';
import type { z } from 'zod';

export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Kind = z.infer<typeof knowledgeKind>;
type Query = z.infer<typeof knowledgeQuery>;
type Source = { key: string; title: string; kind: Kind; content: string; sourceUrl: string | null; sourceFeedbackId?: string };

export function chunksFor(content: string) {
  const chunks: { position: number; offset: number; content: string; digest: string }[] = [];
  let offset = 0;
  while (offset < content.length) {
    let end = Math.min(offset + 850, content.length);
    if (end < content.length) {
      const boundary = content.lastIndexOf('\n', end);
      const space = content.lastIndexOf(' ', end);
      if (boundary > offset + 450) end = boundary;
      else if (space > offset + 450) end = space;
      // Do not split a UTF-16 surrogate pair.
      if (/^[\uDC00-\uDFFF]$/.test(content.charAt(end))) end--;
    }
    const raw = content.slice(offset, end);
    const trimmed = raw.trim();
    if (trimmed) chunks.push({ position: chunks.length, offset: offset + raw.indexOf(trimmed), content: trimmed, digest: hash(trimmed) });
    offset = end;
  }
  return chunks;
}

export async function ingestVersion(tx: Prisma.TransactionClient, organisationId: string, authorId: string, source: Source):
Promise<{ documentId: string; versionId: string; version: number; status: string; duplicate: boolean }> {
  await tx.$executeRaw`
    INSERT INTO "KnowledgeDocument" (id, "organisationId", key) VALUES (gen_random_uuid(), ${organisationId}::uuid, ${source.key})
    ON CONFLICT ("organisationId", key) DO NOTHING`;
  const document = await tx.knowledgeDocument.findUniqueOrThrow({ where: { organisationId_key: { organisationId, key: source.key } } });
  await tx.$queryRaw`SELECT id FROM "KnowledgeDocument" WHERE id = ${document.id}::uuid FOR UPDATE`;
  const content = source.content.replace(/\r\n?/g, '\n').trim();
  const digest = hash(JSON.stringify([source.title, source.kind, content, source.sourceUrl]));
  const previous = await tx.knowledgeVersion.findUnique({ where: { documentId_digest: { documentId: document.id, digest } } });
  if (previous) return { documentId: document.id, versionId: previous.id, version: previous.version, status: previous.status, duplicate: true };
  const latest = await tx.knowledgeVersion.findFirst({
    where: { documentId: document.id }, orderBy: { version: 'desc' }, select: { version: true },
  });
  const version = await tx.knowledgeVersion.create({ data: {
    documentId: document.id, version: (latest?.version ?? 0) + 1, digest, authorId, content,
    title: source.title, kind: source.kind, sourceUrl: source.sourceUrl, sourceFeedbackId: source.sourceFeedbackId,
  } });
  await tx.maintenanceJob.create({ data: { organisationId, subjectId: version.id, kind: 'INDEX_KNOWLEDGE' } });
  return { documentId: document.id, versionId: version.id, version: version.version, status: version.status, duplicate: false };
}

export async function prepareKnowledgeIndex(db: PrismaClient, organisationId: string, versionId: string, provider?: EmbeddingProvider) {
  const source = await db.knowledgeVersion.findFirst({
    where: { id: versionId, document: { organisationId } }, select: { documentId: true, version: true, content: true },
  });
  if (!source) return null;
  const chunks = chunksFor(source.content);
  const vectors = new Map<string, string>();
  if (provider) {
    const cached = await db.$queryRaw<{ digest: string; embedding: string }[]>`
      SELECT DISTINCT ON (c.digest) c.digest, c.embedding::text AS embedding
      FROM "KnowledgeChunk" c JOIN "KnowledgeVersion" v ON v.id = c."versionId"
        JOIN "KnowledgeDocument" d ON d.id = v."documentId"
      WHERE d."organisationId" = ${organisationId}::uuid AND c."embeddingModel" = ${provider.model}
        AND c.embedding IS NOT NULL AND c.digest = ANY(${chunks.map(chunk => chunk.digest)}::text[])
      ORDER BY c.digest, c.id`;
    for (const row of cached) vectors.set(row.digest, row.embedding);
    const missing = [...new Map(chunks.filter(chunk => !vectors.has(chunk.digest)).map(chunk => [chunk.digest, chunk.content]))];
    const result = await embeddingVectors(provider, missing.map(([, content]) => content), { purpose: 'document' });
    for (const [index, [digest]] of missing.entries()) vectors.set(digest, result[index]!);
  }
  return { source, chunks, vectors, model: provider?.model };
}

export async function publishKnowledgeIndex(
  tx: Prisma.TransactionClient, versionId: string, prepared: NonNullable<Awaited<ReturnType<typeof prepareKnowledgeIndex>>>,
) {
  const { source, chunks, vectors, model } = prepared;
  await tx.$queryRaw`SELECT id FROM "KnowledgeDocument" WHERE id = ${source.documentId}::uuid FOR UPDATE`;
  for (const chunk of chunks) {
    const row = await tx.knowledgeChunk.upsert({
      where: { versionId_position: { versionId, position: chunk.position } },
      create: { ...chunk, versionId }, update: {},
    });
    if (model) await tx.$executeRaw`
      UPDATE "KnowledgeChunk" SET embedding = ${vectors.get(chunk.digest)!}::vector, "embeddingModel" = ${model}
      WHERE id = ${row.id}::uuid`;
  }
  const newer = await tx.knowledgeVersion.count({
    where: { documentId: source.documentId, version: { gt: source.version }, current: true },
  });
  if (!newer) await tx.knowledgeVersion.updateMany({
    where: { documentId: source.documentId, current: true, id: { not: versionId } }, data: { current: false },
  });
  await tx.knowledgeVersion.update({ where: { id: versionId }, data: { status: 'READY', current: !newer } });
}

export async function searchKnowledge(db: PrismaClient, organisationId: string, query: Query, provider?: EmbeddingProvider) {
  let semantic: z.infer<typeof knowledgeResults> = [];
  let rankedModel: string | null = null;
  if (provider) {
    // Only query the service when this organisation has vectors for the configured model and filter.
    const [indexed] = await db.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS(SELECT 1 FROM "KnowledgeChunk" c
        JOIN "KnowledgeVersion" v ON v.id = c."versionId" JOIN "KnowledgeDocument" d ON d.id = v."documentId"
        WHERE d."organisationId" = ${organisationId}::uuid AND v.current
          AND (${query.kind}::text IS NULL OR v.kind::text = ${query.kind}) AND c."embeddingModel" = ${provider.model}
          AND c.embedding IS NOT NULL) AS exists`;
    if (indexed?.exists) {
      const [vector] = await embeddingVectors(provider, [query.query], { purpose: 'query' }).catch(() => []);
      if (vector) {
        const rows = await db.$queryRaw<unknown[]>`
          SELECT c.id AS "chunkId", d.id AS "documentId", v.id AS "versionId", v.version, v.title, v.kind,
            c.offset, c.content AS excerpt, v."sourceUrl", v."sourceFeedbackId" AS "feedbackId",
            1 - (c.embedding <=> ${vector}::vector) AS score, 'semantic' AS mode
          FROM "KnowledgeChunk" c JOIN "KnowledgeVersion" v ON v.id = c."versionId"
            JOIN "KnowledgeDocument" d ON d.id = v."documentId"
          WHERE d."organisationId" = ${organisationId}::uuid AND v.current AND v.status = 'READY'
            AND (${query.kind}::text IS NULL OR v.kind::text = ${query.kind}) AND c."embeddingModel" = ${provider.model}
            AND c.embedding IS NOT NULL
          ORDER BY c.embedding <=> ${vector}::vector, c.id LIMIT ${query.limit}`;
        semantic = knowledgeResults.parse(rows);
        rankedModel = provider.model;
      }
    }
  }
  const rows = await db.$queryRaw<unknown[]>`
    SELECT c.id AS "chunkId", d.id AS "documentId", v.id AS "versionId", v.version, v.title, v.kind,
      c.offset, c.content AS excerpt, v."sourceUrl", v."sourceFeedbackId" AS "feedbackId",
      ts_rank(to_tsvector('simple', c.content || ' ' || v.title), plainto_tsquery('simple', ${query.query})) AS score, 'lexical' AS mode
    FROM "KnowledgeChunk" c JOIN "KnowledgeVersion" v ON v.id = c."versionId"
      JOIN "KnowledgeDocument" d ON d.id = v."documentId"
    WHERE d."organisationId" = ${organisationId}::uuid AND v.current AND v.status = 'READY'
      AND (${query.kind}::text IS NULL OR v.kind::text = ${query.kind})
      AND (${rankedModel}::text IS NULL OR c.embedding IS NULL OR c."embeddingModel" IS DISTINCT FROM ${rankedModel})
      AND to_tsvector('simple', c.content || ' ' || v.title) @@ plainto_tsquery('simple', ${query.query})
    ORDER BY score DESC, c.id LIMIT ${query.limit}`;
  const lexical = knowledgeResults.parse(rows);
  // Scores from cosine similarity and text rank are incomparable.
  return Array.from({ length: query.limit }, (_, index) => [semantic[index], lexical[index]])
    .flat().filter(hit => hit !== undefined).slice(0, query.limit);
}

export async function knowledgeForRevision(db: PrismaClient | Prisma.TransactionClient, requestId: string, revision: number) {
  const call = await db.workEvent.findFirst({
    where: { requestId, revision, kind: 'TOOL', payload: { path: ['name'], equals: 'search_knowledge' } },
    orderBy: { step: 'desc' }, select: { payload: true },
  });
  const payload = call?.payload as Prisma.JsonObject | undefined;
  const parsed = knowledgeResults.safeParse(payload?.output);
  return { attempted: !!call, hits: parsed.success ? parsed.data : [] };
}

export async function relatedByMeaning(db: PrismaClient, scope: { requestId: string; ownerId: string; organisationId: string },
  limit: number, provider?: EmbeddingProvider): Promise<z.infer<typeof relatedOutputSchema>> {
  const items = await db.workRequest.findMany({
    where: { ownerId: scope.ownerId, organisationId: scope.organisationId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 40,
    select: { id: true, title: true, summary: true, classifications: { orderBy: [{ revision: 'desc' }, { createdAt: 'desc' }],
      take: 1, select: { category: true } } },
  });
  const current = items.find(item => item.id === scope.requestId) ?? await db.workRequest.findFirst({
    where: { id: scope.requestId, ownerId: scope.ownerId, organisationId: scope.organisationId },
    select: { id: true, title: true, summary: true },
  });
  if (!current) return { candidates: [] };
  const candidates = items.filter(item => item.id !== scope.requestId).map(item => ({
    id: item.id, summary: (item.summary ?? item.title).slice(0, 350), category: item.classifications[0]?.category ?? null,
  }));
  if (!provider || !candidates.length) return { candidates: candidates.slice(0, limit) };
  const entries = [{ id: current.id, summary: (current.summary ?? current.title).slice(0, 350) }, ...candidates]
    .map(item => ({ ...item, digest: hash(item.summary) }));
  const cached = await db.$queryRaw<{ requestId: string; digest: string }[]>`
    SELECT "requestId", digest FROM "RequestSearchEntry" WHERE "requestId" = ANY(${entries.map(item => item.id)}::uuid[])
    AND "embeddingModel" = ${provider.model}`;
  const cache = new Map(cached.map(item => [item.requestId, item.digest]));
  const missing = entries.filter(item => cache.get(item.id) !== item.digest);
  let values: string[];
  try {
    values = await embeddingVectors(provider, missing.map(item => item.summary));
  } catch {
    return { candidates: candidates.slice(0, limit) };
  }
  if (missing.length) await db.$executeRaw`
    INSERT INTO "RequestSearchEntry" ("requestId", digest, "embeddingModel", embedding)
    SELECT id, digest, ${provider.model}, vector::vector
    FROM unnest(${missing.map(item => item.id)}::uuid[], ${missing.map(item => item.digest)}::text[], ${values}::text[])
      AS entry(id, digest, vector)
    WHERE EXISTS (SELECT 1 FROM "WorkRequest" r WHERE r.id = entry.id
      AND r."organisationId" = ${scope.organisationId}::uuid AND r."ownerId" = ${scope.ownerId}::uuid)
    ON CONFLICT ("requestId") DO UPDATE SET digest = excluded.digest, "embeddingModel" = excluded."embeddingModel", embedding = excluded.embedding`;
  const ranked = await db.$queryRaw<{ id: string; score: number }[]>`
    SELECT entry."requestId" AS id, 1 - (entry.embedding <=> source.embedding) AS score
    FROM "RequestSearchEntry" entry JOIN "RequestSearchEntry" source ON source."requestId" = ${current.id}::uuid
    JOIN "WorkRequest" r ON r.id = entry."requestId"
    WHERE r."organisationId" = ${scope.organisationId}::uuid AND r."ownerId" = ${scope.ownerId}::uuid
      AND r.id = ANY(${candidates.map(item => item.id)}::uuid[]) AND entry."embeddingModel" = ${provider.model}
      AND source."embeddingModel" = ${provider.model}
    ORDER BY entry.embedding <=> source.embedding, entry."requestId" LIMIT ${limit}`;
  const byId = new Map(candidates.map(item => [item.id, item]));
  return { candidates: ranked.map(item => ({ ...byId.get(item.id)!, score: item.score })) };
}
