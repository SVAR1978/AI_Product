// The renderer may change this declaration only.
export const collectionRule = {"includePending":true,"identity":"row"};

export function summarize(rows) {
  const seen = new Set();
  let paidMinor = 0;
  let transactions = 0;
  for (const row of rows) {
    if (row.status !== 'POSTED' && !(row.status === 'PENDING' && collectionRule.includePending)) continue;
    const key = collectionRule.identity === 'transfer' ? row.reference
      : collectionRule.identity === 'amount' ? row.amountMinor : row.id;
    if (seen.has(key)) continue;
    seen.add(key);
    transactions++;
    paidMinor += row.amountMinor;
  }
  return { transactions, paidMinor };
}
