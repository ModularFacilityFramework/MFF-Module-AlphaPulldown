#!/usr/bin/env python3
"""Builds AlphaPulldown AlphaFold 2 monomer features (<name>.pkl) from the
AlphaFold 3 feature files this module stores (<name>_af3_input.json.xz).

Experimental. It reuses the sequence search already done for AlphaFold 3, so
nothing is searched again, but the AlphaFold 2 pipeline would have searched
other databases (UniRef90, MGnify, BFD) and found templates; what is built here
is the AlphaFold 3 alignment (unpaired MSA; the paired MSA, which holds the
UniProt hits with species, for pairing the chains) and NO templates. Results
must be compared with native AlphaFold 2 features before they are trusted.

The pickles are written only into the folder given with --out, which must be
the job's own folder: a pickle runs code when it is loaded, so none is ever
read from a folder other people can write to.

Usage: af3_to_af2_features.py --out DIR NAME=FEATURE_FILE [NAME=FEATURE_FILE ...]
"""
import argparse
import json
import lzma
import os
import pickle
import sys

import numpy as np
from alphafold.data import msa_pairing, parsers, pipeline
from alphafold.common import residue_constants

MAX_UNPAIRED_ROWS = 16384
MAX_PAIRED_ROWS = 50000
IDENTIFIER_KEYS = ('msa_species_identifiers', 'msa_uniprot_accession_identifiers')


def read_feature_file(path):
    opener = lzma.open if path.endswith('.xz') else open
    with opener(path, 'rt', encoding='utf-8') as handle:
        return json.load(handle)


def protein_of(data, path):
    """The one protein chain a stored feature file holds."""
    proteins = [s['protein'] for s in data.get('sequences', []) if isinstance(s, dict) and 'protein' in s]
    if len(proteins) != 1:
        raise ValueError('%s holds %d protein chains, expected 1' % (path, len(proteins)))
    return proteins[0]


def parse_alignment(text, sequence, max_rows):
    """An A3M text as an alignment whose first row is the query sequence."""
    text = (text or '').strip()
    if not text:
        text = '>query\n%s' % sequence
    msa = parsers.parse_a3m(text)
    if not msa.sequences or msa.sequences[0].replace('-', '').upper() != sequence.upper():
        # AlphaFold 2 wants the query first: put it there rather than guess
        msa = parsers.parse_a3m('>query\n%s\n%s' % (sequence, text if text.startswith('>') else ''))
    return msa.truncate(max_seqs=max_rows)


def ensure_identifiers(features):
    rows = int(np.asarray(features['msa']).shape[0])
    for key in IDENTIFIER_KEYS:
        if key not in features:
            features[key] = np.array([b''] * rows, dtype=object)
    return features


def empty_template_features(sequence):
    """What AlphaFold 2 itself makes when it finds no template: one zeroed template."""
    num_res = len(sequence)
    features = {
        'template_aatype': np.zeros((1, num_res, len(residue_constants.restypes_with_x_and_gap)), np.float32),
        'template_all_atom_masks': np.zeros((1, num_res, residue_constants.atom_type_num), np.float32),
        'template_all_atom_positions': np.zeros((1, num_res, residue_constants.atom_type_num, 3), np.float32),
        'template_domain_names': np.array([b''], dtype=object),
        'template_sequence': np.array([b''], dtype=object),
        'template_sum_probs': np.array([0], dtype=np.float32),
    }
    features['template_confidence_scores'] = np.array([[1] * len(sequence)])
    features['template_release_date'] = np.array(['none'])
    return features


def feature_dict_for(name, data, path):
    protein = protein_of(data, path)
    sequence = protein['sequence']
    unpaired = parse_alignment(protein.get('unpairedMsa'), sequence, MAX_UNPAIRED_ROWS)
    paired = parse_alignment(protein.get('pairedMsa'), sequence, MAX_PAIRED_ROWS)
    features = {}
    features.update(pipeline.make_sequence_features(sequence=sequence, description=name, num_res=len(sequence)))
    features.update(pipeline.make_msa_features([unpaired]))
    pairing = ensure_identifiers(pipeline.make_msa_features([paired]))
    wanted = msa_pairing.MSA_FEATURES + IDENTIFIER_KEYS
    features.update({'%s_all_seq' % key: value for key, value in pairing.items() if key in wanted})
    features.update(empty_template_features(sequence))
    return sequence, features


def monomeric_object(name, sequence, features):
    from alphapulldown.objects import MonomericObject
    obj = MonomericObject(name, sequence)
    obj.feature_dict = features
    return obj


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--out', required=True, help="the job's own folder for the pickles")
    parser.add_argument('items', nargs='+', help='NAME=FEATURE_FILE')
    args = parser.parse_args(argv)
    os.makedirs(args.out, exist_ok=True)
    for item in args.items:
        name, _, path = item.partition('=')
        if not name or not path:
            parser.error('expected NAME=FEATURE_FILE, got %r' % item)
        target = os.path.join(args.out, '%s.pkl' % name)
        if os.path.exists(target):
            continue
        sequence, features = feature_dict_for(name, read_feature_file(path), path)
        temporary = target + '.part'
        with open(temporary, 'wb') as handle:
            pickle.dump(monomeric_object(name, sequence, features), handle, protocol=4)
        os.replace(temporary, target)
        print('%s: %d residues, %d unpaired rows, %d paired rows' % (
            name, len(sequence), features['msa'].shape[0], features['msa_all_seq'].shape[0]))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
