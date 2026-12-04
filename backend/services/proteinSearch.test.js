const test = require('node:test');
const assert = require('node:assert');
const uniprot = require('./uniprotClient');

const entry = (accession, reviewed) => ({
  primaryAccession: accession,
  uniProtkbId: accession,
  entryType: reviewed ? 'UniProtKB reviewed (Swiss-Prot)' : 'UniProtKB unreviewed (TrEMBL)'
});

// A stand-in for UniProt: answers by which of the two queries was asked.
async function withUniprot(run) {
  const asked = [];
  const real = global.fetch;
  global.fetch = async url => {
    const q = new URL(url).searchParams.get('query');
    asked.push(q);
    const reviewed = q.includes('(reviewed:true)');
    return {
      ok: true,
      headers: { get: () => (reviewed ? '1' : '40') },
      json: async () => ({ results: reviewed ? [entry('P11111', true)] : [entry('A0A000', false), entry('A0A001', false)] })
    };
  };
  try {
    return { out: await run(), asked };
  } finally {
    global.fetch = real;
  }
}

test('the bait search includes unreviewed entries, reviewed ones first, each labelled', async () => {
  const { out, asked } = await withUniprot(() => uniprot.searchProteinsBoth({ query: 'dnaK' }));
  assert.deepStrictEqual(asked.sort(), ['(dnaK) AND (reviewed:false)', '(dnaK) AND (reviewed:true)']);
  assert.deepStrictEqual(out.results.map(r => [r.accession, r.reviewed]), [['P11111', true], ['A0A000', false], ['A0A001', false]]);
  assert.deepStrictEqual(out.totals, { reviewed: 1, unreviewed: 40 });
});
