FROM node:22-alpine
WORKDIR /harness
COPY engine/aggregation.mjs engine/fixtures.json engine/runner.mjs ./
USER 65534:65534
ENTRYPOINT ["node", "/harness/runner.mjs"]
