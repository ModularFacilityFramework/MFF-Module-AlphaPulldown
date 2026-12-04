# AlphaPulldown

An [MFF-core](../mff-core) feature module for running AlphaPulldown jobs on a Slurm cluster. Users define their inputs in the UI; this module generates the job's input files and sbatch script, writes them into the user's core workspace, and submits the job to the Slurm module.

> **Status: in development.** The workflow is being rebuilt around a **Bait** (step 1, done: the Bait tab and a gated Candidates tab shell; candidates, pairing and the ranked summary come next). The tabs follow the plan: **Bait, Candidates, AlphaPulldown, Modelling (ABCFold), Summary**, then Library and Setup (staff also get Speed statistics and Page Access). Only Bait works so far; each later tab is shown but locked until the step before it is confirmed (and until it is built). The old Sequences, MSA (CPU) and Co-folding (GPU) tabs have been taken out of the interface; their code and routes remain and are described below for reference. The earlier phases: (0) project shell, settings and statistics, done; (1) Sequences tab (UniProt search, FASTA, proteome download and browsing, selection, AlphaPulldown files), done; (2) anonymised speed database and estimates in the stats strip, done (estimates read "no estimate yet" until the Features and Co-folding tabs have recorded finished jobs); (3) Features (CPU) tab, done; (4) Co-folding (GPU) tab through the ABCFold module, done (it assumes the ABCFold module's API, which is not documented yet - see the Co-folding section); (5) staff Speed statistics tab and polish, done.

## Quick start

```bash
nvm use
npm install
git config core.hooksPath .githooks   # enables the version-bump pre-commit hook
```

This repo has no local dev harness - real testing happens by installing it into a real mff-core checkout (see below).

## Structure

```
module.manifest.json    # id, label, version, tablePrefix, mountPath - single source of truth
backend/                 # this module's real Express router + own DB tables
frontend/                 # this module's real React components
docs/                       # symlink to mff-core's own docs/ - a shared space core and every module
                            # link to. The coreApi contract, manifest schema, UI guide, and
                            # install/database-provisioning docs are core's own MFF-Core_*.md
                            # files in that shared folder, not duplicated here.
```

## Page state

Every page keeps what the user was doing across leaving it, coming back and reloading, per user: the selected tab, the project tab (core's ProjectTabs) and the target (per project), the Library search text, filter, results and opened proteome, the expanded Speed statistics row, and **unsaved drafts** - the Target editor (name, chains, genome, search boxes, model inputs), the Setup forms and the Page Access ticks. A draft comes back only while what was saved underneath it is unchanged, and is forgotten when saved or reverted; a remembered item that no longer exists falls back to the first one with no error. All of it goes through `frontend/utils/pageState.js`, which uses core's shared `coreApi.usePageState` (keys `alphapulldown.<what>`; per user, saved in the browser and on the server) and falls back to the browser's localStorage on a core that does not have it.

From core 0.1.266, open pages reload themselves after an update. A page-state value may be at most 64 KB, and a very large target's draft can pass that, so while an unsaved draft is over the limit the module holds the reload (`frontend/utils/reloadHold.js`) until the draft is saved, reverted or its screen is left. Everything else is either in page state or sent through core's API client, which core waits for. The Sequences, MSA and Co-folding components are not mounted at present; give them page state or a hold when they are.

## Files in a user's workspace

The backend reads, writes and removes files in a user's workspace only through `backend/services/workspaceFiles.js`, never with `fs` directly: it follows links and refuses anything whose real place is outside that workspace, and never opens a file that is itself a link (HTTP 409). A request value is never joined into a file path unless it exactly matches a fixed list of names or is a checked whole number.

## Dates

Every date a person reads is day month year, `dd/MM/yyyy` or `dd/MM/yyyy HH:mm`: screens format through `frontend/utils/dates.js` and the server's methods paragraphs through `backend/services/dates.js`, both of which use core's own formatter (`coreApi.dates`, core 0.1.247, with a small stand-in on an older core), never the browser's locale; records, files read by programs and the API keep ISO. A date is typed in core's date box (`coreApi.ui.DateInput`; a `DD/MM/YYYY` text box on an older core), never the browser's date input. `backend/services/dates.test.js` fails if code formats a date by locale.

## Colours and layout

Colours come only from core's theme (core 0.1.275 on): CSS variables such as `var(--brand)`, `var(--ink)`, `var(--surface)`, `var(--line)`, `var(--danger)` (errors and delete only) and `var(--status-ok)`, so dark mode works with no extra code. No hex, `rgb()` or colour words anywhere in `frontend/`; `backend/services/theme.test.js` fails if one appears. Buttons: primary `--brand`, secondary transparent with a `--line` border, delete `--danger`. The module's own tab row follows core's tab rules (13 px, active tab with a 2 px `--brand` underline). The page has no title of its own and no outer padding (core gives 8 px); the menu entry sets `icon: 'AP'`. Not a viewer page, so no `viewer` or `focus`.

## Tables

Every table with column headers sorts with core's shared helpers: each data column has an ascending and a descending button, the order is natural (numbers by value, text ignoring case, numbers inside text by value, dates by date, empty cells last) and the choice is saved per user, one key per table (`alphapulldown.<page>.<table>.sort`). Components use `frontend/utils/sortableTable.js` (a thin pass-through to `coreApi.useSortedRows` and `coreApi.ui.SortHeader`) and give each column its raw value; the module has no sorting code of its own, so on a core older than 0.1.223 the tables show rows in the order they came. Three lists in the removed Sequences and Co-folding tabs come from the server a page at a time, so there sorting orders the page shown. A new table must be wired the same way.

## Projects

The module has no projects of its own: baits, candidates and runs belong to a **Science** project. Core's project tabs (`coreApi.ui.ProjectTabs`, core 0.1.227 or later) sit at the top of the page - one per project the user can see, the **Project template** first, and "+ New project" - and everything below shows only the open project's items: its baits and its runs (a table of every user's feature and co-folding runs in it, as last seen). The manifest has `"requires": ["slurm", "abcfold", "science"]` and `"actsAsUsers": true`.

- **Access** is Science's, asked from core on every request (`coreApi.projects.access`, which fails closed): read access reads, write access is needed to change or run anything, and an archived project or the Project template is read-only, even for administrators. The new-bait form sits in core's `ProjectTask`, which greys it with the reason; adding a proteome to the library needs a writable project of one's own (any one; staff excepted), checked by the server with `coreApi.projects.hasWritableProject`. Anyone with write access can change any bait in the project; the bait shows who made it. No access answers 404; Science not available answers 503.
- **Project items.** Each bait and each feature or co-folding run is listed on its project's page in Science (`POST /external/projects/:id/items`, types `target`, `msa_run`, `cofold_run`), updated when its state changes and removed when it is deleted. If Science cannot be told, the work is still saved and the page says the project page was not updated; the next change lists it again.
- **Project template tab:** older work only - baits and runs whose old project has not been moved or no longer exists - read-only, each user's own (administrators and developers see everyone's).
- **Routes:** in `/alphapulldown/projects/:id/...`, `:id` is the Science project id. `GET /projects/:id/runs` lists the project's runs. The old routes that listed, created and deleted local projects, and the staff all-users bait list, are gone.
- **`alphapulldown_projects`** is now only the link between one user's rows in one Science project and that user's workspace folder `P<n>`, made at the user's first change.
- **Old local projects** are moved once, in the background after the module starts: each becomes a Science project **owned by its old owner** (same name; its description says it came from AlphaPulldown), and its baits and runs are listed on it. It is made through Science's `POST /external/project-imports` (Science 0.1.17 or later; `old_id` is the old project's local id), which also takes an owner who may not create projects and answers a repeat with the same project. On an older Science the route is missing and `POST /external/projects` is used. Runs whose old project no longer exists go to Science's **Project template**, in their owner's name. A project that cannot be moved - its owner cannot sign in (inactive, pending, or without access to AlphaPulldown), or, on a Science without the import route, may not create a project - is left as it is: shown under the Project template tab to its owner and staff, not changeable. The move is retried for a few hours (9 tries, further apart each time) and again at every start of the module; the backend log says why. The move is safe to repeat.

## Bait

**Naming (03/12/2026, after the AlphaPulldown papers: Yu et al. 2023; Molodenskiy et al. 2025).** In a pulldown the protein of interest is the **bait** and the list screened against it is the **candidates**. So the Bait tab is what the first version called "Target", and the Candidates tab is what it called "Baits" (proteins picked from the genome). Only what people see was renamed. **In code, tables, routes, page-access keys and saved page state the bait is still called `target`, and the Candidates tab `baits`** - changing them would need migrations (there are none) and would lose saved selections. The map:

| Seen by people | In code and storage |
|---|---|
| Bait tab, bait, bait chains | tab key `target`, `Target*` components, `targetRoutes`/`targetService`/`targetRules`, tables `alphapulldown_targets`, `_target_chains`, `_target_events`, routes `/targets/...`, `/target/genomes`, Science item type `target`, page-state keys `alphapulldown.target.*`, `science-targets`, `sp-target:*`, workspace folder `P<n>/targets/T<id>/` |
| Candidates tab | tab key `baits` (page access), `CandidatesTab.js` |

The old Sequences, MSA and Co-folding pipeline (not in the interface) already used "bait" and "candidate" in the papers' sense (`role` `bait`/`candidate`, `bait_name`/`cand_name`, bait-candidate pairs); that is unchanged and not the same thing as a Bait record: a Bait record is one bait (one chain or a complex) and its genome, the old pipeline held a list of baits and a list of candidates in a project. Science project items for baits are now titled "Bait: name"; a line already listed as "Target: name" is renamed the next time that bait is saved.

The **Bait** tab defines the protein or complex a bait is about, saves it as a draft whenever the user presses Save (valid or not), and confirms it. **Projects belong to the Science module and a project holds one or many baits** (see "Projects" below): the bait selector under the project tabs switches between them, "+ New bait" starts a blank draft, and a bait can be deleted (with its model file). The **Candidates** tab exists but stays locked until the *selected* bait is confirmed; AlphaPulldown, Modelling (ABCFold) and Summary are locked behind it.

- **Chains.** A bait has one chain or many (up to 20, with a copy number each). A chain starts from a **UniProt ID** (the sequence is fetched into the edit box) or from the user's **own sequence** (pasted FASTA or plain text, or a file). **The text in the box is what is used**; UniProt's original is kept beside it so the edit can be described ("26 residues removed from the start (1-26)"). When UniProt lists a signal peptide the box offers a one-click removal.
- **Genome.** Taken by itself from the **first chain started from a UniProt ID**: the proteome its entry cross-references (with several: the reference proteome, then the one matching the entry's strain or taxon; excluded or redundant ones last). The chains are **checked against it at once, before saving**, and the panel shows the proteome's name and id, its reviewed and unreviewed numbers and warnings. A proteome the library does not hold is **downloaded automatically, with progress**; a very large one (20,000 proteins or more) **asks first**, showing its size. A failed download is not retried by itself. An entry with no proteome cross-reference says so and leaves the choice to the user. The user can **change the genome by hand** at any time (organism name, taxon id or proteome id); a hand choice is never overridden, and the history and methods text record where the genome came from and what it replaced. Further chains from another proteome raise the chimera warning. A UniProt chain is confirmed when UniProt lists the accession in that proteome (or, failing that, when the taxon is the same); an own sequence is confirmed when the **shared library's copy of that proteome** holds a protein that is identical, contains it, is contained in it, or is at least 90% identical (point mutants) - the check says which protein and which library release it used. Routes: `GET /target/chain-genome?accession=`, `POST /target/check`.
- **Chimera.** A multi-chain complex with two or more different chains is **chimeric** when any chain is not confirmed in the genome. It can still be confirmed, but only after the user ticks an acknowledgement of a clear warning ("a huge grain of salt"); the warning text, the chains it named and the time are stored with the bait. A single chain or a homo-oligomer is never called chimeric.
- **3D model (optional).** From a **PDB entry** (files.rcsb.org), the **AlphaFold DB** (alphafold.ebi.ac.uk, by UniProt accession), a model the user predicted with **ABCFold** (uploaded) or **any mmCIF/PDB file**. The file is read (mmCIF with the `ciftools` library, PDB with a small reader) and its protein chains are matched to the bait's chains; a loaded or uploaded model becomes the selected model, the user looks at the match and **accepts** it (or removes it). The model is stored in the workspace of whoever loads it (`P<n>/targets/T<id>/model.cif|pdb`) with its SHA-256, and is **not used for folding**: bait and candidates are co-folded.
- **Confirming** needs at least one chain, a genome, and (if a model is loaded) its acceptance, and re-checks every chain first. Changing the chains or the genome of a confirmed bait, or its model, reopens it as a draft and clears the acknowledgement; a rename does not.
- **Who sees it.** Only the owner. Developers and administrators can read every bait (the tab lists them all, owners shown as "First Last (username)" in core's name order) but not change any; anyone else is answered 404. Sharing is a core concern, later.
- **Record for the methods.** Everything recorded is shown as a paragraph under the tab: UniProt accessions with the **release and its date**, the sequence edits, the genome (proteome id, organism, taxon, assembly), which chains were confirmed, the chimera acknowledgement, the model's source, id, version and date, and when it was confirmed - plus a history of events. Tables: `alphapulldown_targets`, `_target_chains`, `_target_events`. Routes: `GET/POST /projects/:id/targets` (list, create), `GET/PUT/DELETE /targets/:tid`, `POST /targets/:tid/validate|confirm`, `POST /targets/:tid/model/fetch|upload|accept`, `DELETE /targets/:tid/model`, `GET /uniprot/entry/:accession`, `GET /target/genomes`, staff `GET /targets`. Page-access keys: `target`, `baits`, `alphapulldown`, `modelling`, `summary`, `library`, `setup`.

## Shared library

Every UniProt proteome used here lives **once**, in one folder shared by all MFF-core users, not once per user. The folder is **site configuration, not a setting**: it comes from core's `.env` as `MODULE_ALPHAPULLDOWN_LIBRARY_DIR` (read with `coreApi.getModuleConfig()`; declared in the manifest's `config`, so Install/Update names it when it is missing). The genetic databases folder is `MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR`. Neither has a default; when a key is missing the Library tab and the features stage say which key to set and never guess a path. Changing either needs a restart of core's backend. Nothing about them is stored in the module's database or shown as a setting (an old `library_dir`, `data_dir` or `pdb_seqres_path` column in an existing database is simply no longer used; `pdb_seqres.txt` is taken from `<GENETIC_DB_DIR>/pdb_seqres/` when present).

```
<LIBRARY_DIR>/
  README.txt
  proteomes/<Genus_species>_<strain>_<UPID>/<UniProt release>/
      proteome_all.fasta  proteome_reviewed.fasta (when there are reviewed entries)  metadata.json
  features/<UPID>_<release>_<subset>_<tag>_<config hash>/set.json, <name>_af3_input.json.xz, .locks/
```

Example: `proteomes/Escherichia_coli_K12_UP000000625/2026_04/`. Names are ASCII with spaces and symbols turned into `_`. A proteome downloaded with isoforms is its own release folder, `2026_04_isoforms` (release label `2026_04i`). Proteomes stored in the earlier layout (`proteomes/<UPID>/<release>/<all|reviewed>/proteome.fasta`) are still read, so the Bait tab's proteome check and existing projects keep working; they have no ID-card data.

- **A release is immutable.** A new UniProt release is a new folder; a release the library holds is never overwritten or downloaded again. `metadata.json` (and the rows in `alphapulldown_library_proteomes`) holds everything on the ID card plus the download date, source URLs, **SHA-256** and counts.
- **Find and download (Library tab).** The tab opens with a suggested list (E. coli K12, M. tuberculosis H37Rv, C. crescentus NA1000 and CB15, B. cellulosilyticus WH2, T. brucei brucei TREU927, M. smegmatis mc2155) with sizes and whether EMBL has precomputed features (only E. coli of these); a search by organism name, taxon id or proteome id (UP...) replaces it. Results give organism, strain, UPID, reference or not, protein count, reviewed count, BUSCO, assembly and the download size. UniProt does not give the size of a download, so it is always an **estimate** (about 460 bytes per entry) and labelled so. Anyone with a writable project can download; it runs **in the backend with a progress bar, goes on when the page is left**, and can be restarted (UniProt's stream cannot be resumed, so it starts again; the half-written copy is thrown away and never replaces a release). The entry count must equal UniProt's, or the download fails. By default only the canonical sequence of each gene is taken; an option adds the isoforms. A proteome UniProt holds only in UniParc (non-reference ones such as B. cellulosilyticus WH2 have no UniProtKB entries) is downloaded from UniParc and says so.
- **Warnings** (shown on results and on the ID card; they inform, they never block): not a reference proteome; none or few reviewed (Swiss-Prot) entries, with the percentage (annotations are automatic, so the Candidates filters on them are less reliable); low BUSCO completeness or high duplication; flagged redundant or excluded by UniProt; held only in UniParc; very large (download size and the features it will need).
- **ID card** per proteome: organism, lineage, taxon, strain, UPID, reference status, UniProt release and date, genome assembly (id, level, source link), components with protein counts, gene count, protein count, reviewed and unreviewed, isoforms, BUSCO and CPD, protein existence levels, annotation scores, counts of subcellular location groups, top keywords and GO categories, the local state (path, size, date, SHA-256, feature sets) and a citation text for the methods. Routes: `GET /library`, `/library/suggested`, `/library/search?q=`, `/library/card/:upid`, `/library/downloads`, `POST /library/downloads`, staff `PUT /library/config` (the feature set tag only), `DELETE /library/proteomes/:id`. Table `alphapulldown_library_downloads` keeps the progress of downloads, so a restart of the backend marks the running ones "interrupted".
- **Knowing what you are taking.** The suggested list, search results, download choice and ID card explain in a few lines what "all" and "reviewed" mean, what an unreviewed entry is, which set suits that proteome (the app says "use all", "use reviewed" or "either" from its own counts: reviewed only when it covers at least 90% of the genes and is not nearly the whole proteome), canonical or isoforms, and reference or not. The ID card also counts the proteins named "Uncharacterized", shows the annotation-score distribution, and splits every location, keyword and GO count into curated (from reviewed entries) and automatic (from unreviewed ones). A reviewed entry can still carry some automatic GO terms; UniProt's evidence codes are not counted.
- **A feature set** holds the input features of ONE proteome version built under ONE configuration: format (AlphaPulldown's AlphaFold 3 input JSON), template cut-off date, genetic database folder and the staff **feature set tag**. A different configuration is a different folder, so features built two ways never mix. `set.json` records that configuration and, written by the first job that builds into the set, the **software and database versions**: AlphaPulldown, AlphaFold 3 and JAX versions, and the name, size and date of every database file the pipeline reads (UniRef90, MGnify, UniProt, BFD, PDB mmCIF, pdb_seqres). Every later job checks that its own environment has the same fingerprint before adding anything and stops (exit 3, with the differences in `slurm.err`) if the databases or software changed: staff then change the tag in Setup so a new set starts.
- A project that picks proteins from a library proteome keeps `proteome_id` and the accession with each protein, so it is tied to that exact version.

## Reviewed and unreviewed, everywhere

**Rule:** wherever a set of proteins is shown or saved, it says "xx reviewed, yy unreviewed", and every protein row says whether it is reviewed. Done so far: Library tables, search results, downloads and ID card; the Bait tab (genome card and genome search, each chain, the chain total, what an own sequence matched, and the chain's protein search, which lists reviewed matches first and then unreviewed ones, labels each, counts both and can be set to reviewed only); the starting proteome on the Candidates tab; and the bait's methods text, which also records the copy of the proteome own sequences were searched in (release, all or reviewed entries, canonical or with isoforms). A user's own sequence is neither reviewed nor unreviewed and is counted apart; sequences of a UniParc-only proteome count as unreviewed. The hidden Sequences, MSA and Co-folding tabs have not been changed.

**Candidates tab (design, not built).** When it is built it must:
- state "xx reviewed, yy unreviewed" for the starting proteome, after each filter, and for the final list;
- show on each protein row whether it is reviewed, and let the list be filtered and sorted by it;
- for every annotation filter (function, location, GO, keywords), say how many of the proteins it kept were matched on curated and how many on automatic annotation;
- record which set each candidate list used (all or reviewed, canonical or isoforms, UniProt release) with its counts, and write it into the methods text.

The same counts carry on into the AlphaPulldown jobs, the results, the Summary and their methods text.

## Features stage

The Features (CPU) tab runs AlphaPulldown's `create_individual_features.py --data_pipeline=alphafold3 --compress_features=True` for the project's distinct proteins against the cluster's genetic databases (the installed AlphaPulldown 2.9 with AlphaFold 3's data pipeline, which has no MMseqs2 mode; `pdb_seqres` sits in a subfolder and is passed explicitly). A run is **one Slurm job**: its script searches `Proteins searched at once` proteins in parallel with `xargs -P` inside a single allocation (a job array would need the Slurm module to confirm array handling, `requests/S1-slurm-array-jobs.md`).

- **Proteins from a library proteome** are built into that proteome version's feature set - once for everybody, under a per-protein lock so two users asking for the same protein compute it once - and **symlinked** into the project's `features/` folder (no copy). A protein already in the set is only linked. "Search again" never rebuilds a shared feature.
- **The user's own pasted sequences** are built in the project's own `features/` folder as before.
- Before searching, the job runs `capture_env.py`, which records the software and databases it really runs with in `environment.json` and checks the feature sets as described above.
- Each run has its own folder, `module-AlphaPulldown/P<n>/msa/run-<id>/`: `submit.sh`, `run_one.sh`, `capture_env.py`, `msa_input.fasta`, `msa_names.txt`, `msa_lengths.txt`, `msa_targets.txt`, `sets.txt`, `timings.tsv`, `environment.json`, `provenance.json` and one log per protein in `logs/`. `timings.tsv` records index, length, seconds, exit code and status - no names - and is copied into the anonymised speed database the first time the run is seen finished.
- The features are AlphaPulldown/AlphaFold 3 input JSON files (one protein chain each, MSA and templates filled). **The ABCFold module does not accept them yet**: it builds its own input from sequences only (confirmed with its session). The preferred hand-off, a per-chain `featuresPath` on `POST /jobs` merged into the generated input, has been put to that session; until it exists the prediction stage sends sequences only.

## Provenance

Every run records exactly what it used, so a methods section can be written from it:

- `alphapulldown_msa_runs.provenance_json` and `provenance.json` in the run folder: the module version, the settings (environment, database folder, pdb_seqres, template cut-off), one entry per proteome version used (UPID, organism, taxon, UniProt release and date, content, entry count, SHA-256) with its feature set (id, key, tag, format, template cut-off), the number of proteins that were the user's own, and - added when the job ends - the software versions and database files the job itself recorded.
- `alphapulldown_cofold_runs.provenance_json`: the same proteome/feature-set facts for the proteins a prediction run folds (read from where the project's feature links point, so it is what is on disk), plus the options chosen.
- `GET /alphapulldown/projects/:id/provenance` and the **Methods** panel under the Features and Co-folding tabs write a paragraph from the project's latest finished feature run and latest prediction run, with the AlphaPulldown2 citation (Molodenskiy et al. 2025, Bioinformatics, doi:10.1093/bioinformatics/btaf115). A fact that was not recorded is listed as missing, never filled in.

## Co-folding stage

The Co-folding (GPU) tab folds every bait-candidate pair (or, for the other modes, every pair of two proteins, or each protein alone for a homo-oligomer) with **one ABCFold job per pair**, created through the ABCFold module with `coreApi.callModule(token, 'abcfold', ...)` and the calling user's own token. The tab plans a run first: how many pairs, how many are already folded or held back for size (over `warn_max_complex_aa`), an estimate from the speed samples filed under the same options, and the first few pairs. A run holds at most 5,000 pairs; narrow a bigger selection by bait or with a limit. Options: model seeds, GPUs per pair, MSA search (leave to the ABCFold module, MMseqs2 server, or local database), templates, and handing over the MSAs from the MSA tab.

**There is no background process.** A run advances only while its owner has the page open: each time the tab loads the run list, it refreshes the submitted pairs from ABCFold, ingests the finished ones into the speed database (once each), and submits queued pairs while fewer than `Co-folding jobs in flight` (Setup) are running. Close the page and nothing more is submitted until it is opened again; jobs already submitted keep running on the cluster. The tab says so. A pair that cannot be submitted is retried up to three times, then marked SUBMIT_FAILED (one failure stops that round, so a missing ABCFold module is one message, not hundreds). "Retry failed" puts failed pairs back in the queue; "Cancel" drops the queued ones and cancels the submitted ones in Slurm (through the Slurm module, using the Slurm job id ABCFold answered with).

**The ABCFold API is assumed, not documented** (`requests/A2-abcfold-documented-external-surface.md`). `backend/services/abcfoldClient.js` is the only place that knows it: `POST /jobs` with name, `sequences` (`{type, id, sequence}`, one chain per copy), `modelSeeds`, `models: ['alphafold3']`, `templates`, `gpuCount` and optionally `mmseqs2`, answering `{id, status, slurm_job_id}`; `GET /jobs/:id/status` answering `state`, `submittedAt`, `startedAt`, `endedAt`. If the real module differs, change that file.

**MSA reuse is not available yet.** The ABCFold module accepts no precomputed MSA or features (`requests/A1-abcfold-per-chain-msa.md` is still open). The Features stage no longer writes `<name>.a3m` files (the AlphaFold 3 pipeline leaves `<name>_af3_input.json.xz` instead), so the "hand over the MSAs" box finds nothing to hand over and the prediction stage searches for its own MSAs.

Each pair's end state becomes one speed sample (stage `fold`, both lengths, method label such as `s2-mmseqs2`, hardware `gpu<N>`, run and queue seconds from the Slurm timestamps ABCFold reports, outcome ok/oom/timeout/failed). Cancelled and never-submitted pairs give no sample.

## Speed estimates

Every finished MSA or co-folding job adds one anonymised row to `alphapulldown_speed_samples`: sizes in amino acids, a method label, a hardware label, run and queue seconds, an outcome and the day. No user, project, job, protein name, accession or sequence is stored, and there is no route that lets a client write to the table - only the module's own backend does, from jobs it observed. The stats strip turns those samples into a typical and a slow-case wall time and CPU/GPU-hours, with a confidence level:

- fewer than 5 finished samples: no estimate, just how many have been recorded
- 5 to 29: low confidence; 30 or more: good
- confidence also drops to low when the estimate borrows samples from other hardware, or when many jobs are larger than anything measured (the figures are then shown as a minimum)
- similar-sized jobs that failed or ran out of memory are reported as a warning
- the MSA estimate uses the caller's Setup values; the co-folding estimate uses the options of the project's latest co-folding run, or pools every fold sample until the project has one (the strip says so). The Co-folding tab's plan estimates for the options being chosen.

## Speed statistics (staff)

Staff (the same roles as Page Access) get a **Speed statistics** tab that shows what the speed database holds: samples recorded in total and per stage (finished or not), samples per day for the last 30 days, and one row per class - a method on one kind of hardware, which is exactly what an estimate learns from. Each class shows its sample count, how many finished and how many did not (out of memory, timed out, failed), a confidence level (none under 5 finished samples, low under 30, good from 30 - the same thresholds as the stats strip), the typical and slow (90th percentile) run time, the median queue wait, and the sizes covered. A row opens into timings by size band. Labels read in words ("3 seeds, MMseqs2 server, templates"; "2 GPUs") with the raw label on hover.

It is read-only: `GET /alphapulldown/speed/summary` is the only route, there is none that adds, edits or deletes a sample, and the response carries no names because the table holds none. Classes are built from the newest 20,000 samples per stage (the ones the estimator reads); when the table is bigger the tab says so. The tab is not a page-access key: it is for staff only.

## Installing into a real mff-core checkout

Clone this repo to `App_frontend/src/core/alphapulldown/` inside a real mff-core checkout (or use Install on Preferences → Modules). This module's id, `alphapulldown`, must match that folder name.

Install provisions this module's own database and user, generates a random password, and writes `MODULE_ALPHAPULLDOWN_DB_HOST`/`_USER`/`_PASSWORD`/`_NAME` into `App_backend/.env` itself - nothing for an admin to type. Full mechanism: `docs/MFF-Core_module-database-provisioning.md`. The Slurm and ABCFold modules (`requires: ["slurm", "abcfold"]` in the manifest) must be installed first, and a dedicated `GRANT ... ON mff_module_alphapulldown.*` line may be needed once per deployment - see that same doc's provisioning section.

Then add the site's two paths to `App_backend/.env` (they are not generated): `MODULE_ALPHAPULLDOWN_LIBRARY_DIR` (the shared library folder) and `MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR` (the genetic databases). Restart core's backend afterwards so it picks up the new `.env` values.
