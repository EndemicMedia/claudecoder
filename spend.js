const { load, save } = require('./store');

/** Spending across runs, by month and by pull request or issue. */
async function openLedger(github, { number, perPr = Infinity, monthly = Infinity, now = new Date() }) {
  const month = now.toISOString().slice(0, 7);
  const read = async () => {
    const record = await load(github, 'spend');
    record.data.months ||= {};
    record.data.prs ||= {};
    return record;
  };
  const first = await read();
  const limited = perPr !== Infinity || monthly !== Infinity;
  if (first.corrupt && limited) throw new Error('The spending record in refs/claudecoder/spend is unreadable.');
  const { data } = first;
  const spentMonth = data.months[month] || 0;
  const spentPr = (number && data.prs[number]) || 0;

  const remaining = Math.min(monthly - spentMonth, number ? perPr - spentPr : Infinity);
  if (remaining <= 0) {
    throw new Error(spentMonth >= monthly
      ? `The monthly spending limit of $${monthly} is used up.`
      : `The spending limit of $${perPr} for this pull request is used up.`);
  }
  // A limit that cannot be recorded would never be reached
  if (limited) {
    await save(github, 'spend', first).catch(error => {
      throw new Error(`Spending limits need to write refs/claudecoder/spend (contents: write). ${error.message}`);
    });
  }

  return {
    remaining,
    // Read again before writing; retried if another run wrote in between
    async record(cost) {
      if (!cost) return { month: spentMonth, pr: spentPr };
      const round = value => Math.round(value * 1e6) / 1e6;
      for (let attempt = 1; ; attempt++) {
        const latest = await read();
        latest.data.months[month] = round((latest.data.months[month] || 0) + cost);
        if (number) latest.data.prs[number] = round((latest.data.prs[number] || 0) + cost);
        try {
          await save(github, 'spend', latest);
          return { month: latest.data.months[month], pr: latest.data.prs[number] || 0 };
        } catch (error) {
          if (attempt >= 5) throw error;
        }
      }
    }
  };
}

module.exports = { openLedger };
