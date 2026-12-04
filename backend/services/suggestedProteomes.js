// The proteomes the Library tab always lists, from two sources:
// model organisms the facility's users ask for, and the 16 organisms EMBL
// offers precomputed AlphaPulldown features for
// (https://s3.embl.de/alphapulldown/index.html, input_features/). The ids were
// checked against UniProt 2026_04 (04/12/2026): all reference proteomes.
// Sizes and counts are read live from UniProt, not kept here.
//
// emblFeatures: EMBL has precomputed features for this proteome. Those of
// these organisms are AlphaFold 2 features, not the AlphaFold 3 input this
// module builds, so they do not replace building them here.
const SUGGESTED = [
  { upid: 'UP000000625', name: 'Escherichia coli K12', emblFeatures: true },
  { upid: 'UP000001584', name: 'Mycobacterium tuberculosis H37Rv', emblFeatures: false },
  { upid: 'UP000001364', name: 'Caulobacter crescentus NA1000', emblFeatures: false },
  { upid: 'UP000001816', name: 'Caulobacter crescentus CB15', emblFeatures: false },
  { upid: 'UP000061809', name: 'Bacteroides cellulosilyticus WH2', emblFeatures: false },
  { upid: 'UP000008524', name: 'Trypanosoma brucei brucei TREU927 (strain 927/4 GUTat10.1)', emblFeatures: false },
  { upid: 'UP000000757', name: 'Mycolicibacterium smegmatis mc2155', emblFeatures: false }
];

const EMBL_MODELS = [
  ['UP000006548', 'Arabidopsis thaliana'],
  ['UP000001940', 'Caenorhabditis elegans'],
  ['UP000000559', 'Candida albicans'],
  ['UP000000437', 'Danio rerio'],
  ['UP000002195', 'Dictyostelium discoideum'],
  ['UP000000803', 'Drosophila melanogaster'],
  ['UP000000625', 'Escherichia coli K12'],
  ['UP000008827', 'Glycine max'],
  ['UP000005640', 'Homo sapiens'],
  ['UP000000805', 'Methanocaldococcus jannaschii'],
  ['UP000000589', 'Mus musculus'],
  ['UP000059680', 'Oryza sativa'],
  ['UP000002494', 'Rattus norvegicus'],
  ['UP000002311', 'Saccharomyces cerevisiae'],
  ['UP000002485', 'Schizosaccharomyces pombe'],
  ['UP000007305', 'Zea mays']
].map(([upid, name]) => ({ upid, name, emblFeatures: true }));

// Both as one list, an organism in both only once.
const LISTED = [...SUGGESTED, ...EMBL_MODELS.filter(e => !SUGGESTED.some(s => s.upid === e.upid))];

const hasEmblFeatures = upid => LISTED.some(s => s.upid === upid && s.emblFeatures);

module.exports = { SUGGESTED, EMBL_MODELS, LISTED, hasEmblFeatures };
