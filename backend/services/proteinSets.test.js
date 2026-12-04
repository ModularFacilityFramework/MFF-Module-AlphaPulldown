const test = require('node:test');
const assert = require('node:assert');
const { splitText, adviseSet, splitOfRelease, splitOfEntries } = require('./proteinSets');
const { warningsFor } = require('./proteomeWarnings');
const { methodsText } = require('./targetRules');

const card = (proteinCount, reviewedCount, geneCount) => ({ proteinCount, reviewedCount, unreviewedCount: proteinCount - reviewedCount, geneCount, isReference: true });

test('a set is described as reviewed and unreviewed, and not guessed when unknown', () => {
  assert.strictEqual(splitText(340, 3519), '340 reviewed, 3,519 unreviewed');
  assert.strictEqual(splitText(null, null), '');
  assert.strictEqual(splitText(undefined, 3), '');
});

test('mostly unreviewed proteomes (bacteria, parasites) should use all', () => {
  for (const [total, reviewed] of [[3859, 340], [8588, 121], [5475, 0]]) {
    assert.strictEqual(adviseSet(card(total, reviewed, total)).use, 'all', `${reviewed}/${total}`);
  }
  assert.match(adviseSet(card(3859, 340, 3859)).text, /only 340 of 3,859 proteins \(8\.8%\)/);
});

test('human, where reviewed covers about one protein per gene, should use reviewed', () => {
  const advice = adviseSet(card(263886, 20414, 20652));
  assert.strictEqual(advice.use, 'reviewed');
  assert.match(advice.text, /20,414 reviewed for 20,652 genes/);
});

test('a fully curated proteome can use either; unknown counts get no advice', () => {
  assert.strictEqual(adviseSet(card(4403, 4403, 4403)).use, 'either');
  assert.strictEqual(adviseSet({ proteinCount: 10, reviewedCount: null }).use, '');
  assert.strictEqual(adviseSet({ proteinCount: 10, reviewedCount: 0, uniparcOnly: true }).use, 'all');
});

test('the few-reviewed warning does not push human away from its reviewed set', () => {
  const human = warningsFor(card(263886, 20414, 20652)).find(w => w.code === 'few_reviewed');
  assert.match(human.text, /reviewed set is the one to use/);
  const bacterium = warningsFor(card(8588, 121, 8588)).find(w => w.code === 'few_reviewed');
  assert.match(bacterium.text, /filters on them are less reliable/);
});

test('a release says how many of its proteins are reviewed, however it was stored', () => {
  const all = { subset: 'all', entries: 100 };
  const rev = { subset: 'reviewed', entries: 30 };
  assert.deepStrictEqual(splitOfRelease([all, rev]), { reviewed: 30, unreviewed: 70 });
  assert.deepStrictEqual(splitOfRelease([all], { uniprot: { expectedReviewed: 0 } }), { reviewed: 0, unreviewed: 100 });
  assert.deepStrictEqual(splitOfRelease([rev]), { reviewed: 30, unreviewed: 0 });
  assert.deepStrictEqual(splitOfRelease([all]), { reviewed: null, unreviewed: null });
  assert.deepStrictEqual(splitOfEntries([{ reviewed: true }, { reviewed: false }, {}]), { reviewed: 1, unreviewed: 2 });
});

test('the methods text states the sets: bait chains, genome and the copy searched', () => {
  const chain = (extra) => ({ copies: 1, length: 50, ...extra });
  const text = methodsText({
    genome: { upid: 'UP000001364', organism: 'Caulobacter vibrioides', taxId: 565050, reviewedCount: 340, unreviewedCount: 3519 },
    chains: [
      chain({ label: 'A', origin: 'uniprot', accession: 'P0AEX9', uniprot: { reviewed: true }, validation: { status: 'matched' } }),
      chain({
        label: 'B',
        origin: 'sequence',
        validation: {
          status: 'matched',
          match: { accession: 'A0A0H3C2Q5', reviewed: false },
          proteome: { release: '2026_04', releaseDate: '2026-11-04', subset: 'all', sha256: 'x', reviewed: 340, unreviewed: 3519 }
        }
      })
    ]
  });
  assert.match(text, /2 chains: 1 reviewed, 0 unreviewed UniProt entry; 1 sequence supplied by the user\./);
  assert.match(text, /UniProt entry P0AEX9 \(reviewed, Swiss-Prot\)/);
  assert.match(text, /closest to UniProt entry A0A0H3C2Q5 \(unreviewed, TrEMBL\)/);
  assert.match(text, /3,859 proteins for it: 340 reviewed, 3,519 unreviewed\./);
  assert.match(text, /Chain B was searched .* release 2026_04 \(04\/11\/2026\): all entries, reviewed and unreviewed, canonical sequences only \(340 reviewed, 3,519 unreviewed\)\./);
});
