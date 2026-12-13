const byId = id => document.getElementById(id);
const date = byId('date');
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const amount = minor => inr.format(minor / 100);
let current = 0;

async function load(path, date) {
  const params = date ? '?' + new URLSearchParams({ date }) : '';
  const response = await fetch('/api/v1/' + path + params);
  if (!response.ok) throw new Error('Unable to load ' + path);
  return (await response.json()).data;
}

function list(element, items) {
  element.replaceChildren(...items.map(text => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
}

async function refresh() {
  const sequence = ++current;
  const selected = date.value;
  byId('status').textContent = 'Loading collection records…';
  try {
    const [daily, total, payments, directory, policy] = await Promise.all([
      load('collections', selected), load('totals'), load('payments', selected), load('directory'), load('policy'),
    ]);
    const logs = await load('logs', selected);
    if (sequence !== current) return;
    const names = new Map([...directory.customers, ...directory.agents].map(entry => [entry.id, entry.name]));
    byId('daily').textContent = amount(daily.paidMinor);
    byId('count').textContent = daily.transactions;
    byId('total').textContent = amount(total.paidMinor);
    byId('payments').replaceChildren(...payments.map(payment => {
      const row = document.createElement('tr');
      for (const text of [payment.reference, names.get(payment.customer), names.get(payment.agent), payment.status, amount(payment.amountMinor)]) {
        row.insertCell().textContent = text;
      }
      return row;
    }));
    list(byId('agents'), directory.agents.map(agent => agent.name + ' · ' + agent.postedTransfers + ' posted transfers'));
    byId('policy').textContent = policy.payments;
    byId('calling').textContent = policy.calling;
    list(byId('logs'), logs.map(log => new Date(log.createdAt).toLocaleTimeString() + ' · ' + log.event + ' · ' + log.details.transactions + ' transactions'));
    byId('status').textContent = '';
  } catch (error) {
    if (sequence === current) byId('status').textContent = error.message + '. Change the reporting date to retry.';
  }
}
date.addEventListener('change', refresh);
void refresh();
