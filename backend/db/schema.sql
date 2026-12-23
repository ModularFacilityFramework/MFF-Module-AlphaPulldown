-- This module's own tables. No migrations, ever - this file is the single
-- source of truth for this module's schema, edited directly (same rule as
-- mff-core's own App_backend/install/schema.sql). Every table MUST be
-- prefixed with module.manifest.json's tablePrefix ("alphapulldown_" -
-- rename both together if you rename the module).
--
-- Imported by mff-core's own moduleDatabaseProvisioner.js, against this
-- module's own dedicated database (mff_module_<id>) created for it at
-- Install/Update time - see backend/config/database.js's header comment for
-- how this module reads it, and mff-core's own
-- docs/MFF-Core_module-database-provisioning.md for how core provisions it.
--
-- Core's schema diffing only ever ADDS tables and columns: a column added
-- later must be nullable or carry a DEFAULT, and a column's type is never
-- changed after the fact. Tables for the MSA stage and the co-folding stage
-- are added in the phases that build them.

-- One row per user, upserted from the Setup tab. Holds this module's OWN
-- resource request for the CPU (MSA) stage and its AlphaPulldown environment
-- settings. The co-folding stage runs through the ABCFold module, which has
-- its own per-user settings - nothing about GPU jobs is stored here.
-- account/email come straight from coreApi at request time (req.user.username,
-- coreApi.listUsers()), and every output directory comes from
-- coreApi.getUserWorkspacePath(req.user) - none of them is cached here.
-- Every value below ends up inside a generated sbatch script, so
-- backend/routes/settingsRoutes.js validates each one against a strict
-- pattern before it is ever stored.
CREATE TABLE IF NOT EXISTS alphapulldown_settings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT NOT NULL,
  slurm_mail_type VARCHAR(50) NOT NULL DEFAULT 'BEGIN,END,FAIL',
  -- 'micromamba' or 'conda' - which environment manager activates env_name
  -- in the generated sbatch script. Not an ENUM: this file has no
  -- migrations, ever, and a free-form default is easier to extend later.
  env_manager VARCHAR(20) NOT NULL DEFAULT 'micromamba',
  env_name VARCHAR(255) NOT NULL DEFAULT 'alphafold3_alphapulldown',
  -- The genetic database folder and the pdb_seqres file are the site's, not the
  -- user's: the folder comes from core's .env (MODULE_ALPHAPULLDOWN_GENETIC_DB_DIR)
  -- and pdb_seqres is looked for in it. Older databases still hold two columns
  -- for them (data_dir, pdb_seqres_path); nothing reads or writes them any more.
  -- Empty (or the old default 2050-01-01) = today.
  max_template_date VARCHAR(10) NOT NULL DEFAULT '',
  -- Resource request of ONE MSA array task (one protein).
  -- The searches use CPUs only. An empty value (older rows) is read as 'cpu'.
  msa_partition VARCHAR(100) NOT NULL DEFAULT 'cpu',
  msa_cpus_per_task INT NOT NULL DEFAULT 4,
  msa_mem VARCHAR(20) NOT NULL DEFAULT '64G',
  msa_time VARCHAR(20) NOT NULL DEFAULT '10:00:00',
  -- How many proteins one MSA job searches at once (its single allocation
  -- holds this many per-protein slots), and how many ABCFold jobs may be in
  -- flight at once.
  msa_array_throttle INT NOT NULL DEFAULT 4,
  cofold_max_parallel INT NOT NULL DEFAULT 20,
  -- A complex longer than this (residues) is flagged as unlikely to be
  -- feasible. Defaults to AlphaPulldown's own length filter for AlphaFold2.
  warn_max_complex_aa INT NOT NULL DEFAULT 5000,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_owner_id (owner_id)
  -- No FK to setup_users(id) here on purpose: this module's own schema
  -- shouldn't be tightly coupled to core's internal table structure.
  -- owner_id is validated at the application layer (req.user.id, from
  -- coreApi.authenticateToken) instead.
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The shared library: ONE row (id 1), written by staff in Setup. The folder
-- that holds every proteome and every feature set (one copy for all users) is
-- NOT stored here: it comes from core's .env (MODULE_ALPHAPULLDOWN_LIBRARY_DIR).
-- Older databases still hold a library_dir column that nothing reads any more.
-- feature_set_tag is bumped by staff whenever the genetic databases or the
-- AlphaPulldown software are updated, so features built with the old and the
-- new setup never share a folder.
CREATE TABLE IF NOT EXISTS alphapulldown_library_config (
  id TINYINT NOT NULL PRIMARY KEY,
  feature_set_tag VARCHAR(32) NOT NULL DEFAULT 'v1',
  -- What the jobs of the precompute service ask for. They run as the facility's
  -- service account, so nobody's own Setup values are used. Saved by
  -- developers and administrators; validated like the Setup values.
  service_cpus INT NOT NULL DEFAULT 4,
  service_mem VARCHAR(20) NOT NULL DEFAULT '64G',
  service_time VARCHAR(20) NOT NULL DEFAULT '10:00:00',
  service_env_manager VARCHAR(20) NOT NULL DEFAULT 'micromamba',
  service_env_name VARCHAR(255) NOT NULL DEFAULT 'alphafold3_alphapulldown',
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Settings that belong to the site, one row per setting, saved by staff in Setup
-- (a value in core's .env, when there is one, overrides it). name 'af2_weights_dir':
-- the folder that holds params/ with the AlphaFold 2 multimer v3 parameters.
CREATE TABLE IF NOT EXISTS alphapulldown_site_settings (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value VARCHAR(500) NOT NULL DEFAULT '',
  updated_by BIGINT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per proteome VERSION in the library: a UniProt proteome id at one
-- UniProt release (release_name 2026_04, or 2026_04i for the same release with
-- isoforms), either all entries or reviewed (Swiss-Prot) only - the two files
-- of one release folder. Files are immutable; a new release is a new row. metadata.json beside the FASTA
-- holds the same facts (and more) on disk; this row is the index the tab
-- lists and the key sequences and runs point at. sha256 is of that FASTA file.
CREATE TABLE IF NOT EXISTS alphapulldown_library_proteomes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  upid VARCHAR(12) NOT NULL,
  release_name VARCHAR(10) NOT NULL,
  release_date VARCHAR(30) NOT NULL DEFAULT '',
  subset VARCHAR(10) NOT NULL DEFAULT 'all',
  organism VARCHAR(255) NOT NULL DEFAULT '',
  tax_id INT NULL,
  proteome_type VARCHAR(50) NOT NULL DEFAULT '',
  entries INT NOT NULL DEFAULT 0,
  bytes BIGINT NOT NULL DEFAULT 0,
  sha256 CHAR(64) NOT NULL DEFAULT '',
  source VARCHAR(120) NOT NULL DEFAULT '',
  metadata_json MEDIUMTEXT NULL,
  downloaded_at DATETIME NOT NULL,
  added_by BIGINT NULL,
  UNIQUE KEY uniq_proteome_version (upid, release_name, subset)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per feature set: the AlphaPulldown input features of one proteome
-- version under one build configuration (format, template cut-off, database
-- folder, staff tag). set_key is the folder name under <library>/features/.
-- The software and database versions the files were built with are recorded
-- by the first job that builds into the set, in set.json beside the files,
-- and every later job checks them before adding anything.
CREATE TABLE IF NOT EXISTS alphapulldown_library_feature_sets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  proteome_id BIGINT NOT NULL,
  set_key VARCHAR(120) NOT NULL,
  tag VARCHAR(32) NOT NULL,
  format VARCHAR(20) NOT NULL DEFAULT 'af3_json',
  max_template_date VARCHAR(10) NOT NULL,
  data_dir VARCHAR(500) NOT NULL,
  created_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_set_key (set_key),
  KEY idx_proteome_id (proteome_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The Bait tab (the protein of interest in a pulldown; "target" is its
-- code and storage name, unchanged so no data moves). A target is the protein (one chain) or complex (several
-- chains) the user is interested in; a project holds one or many, and
-- only its owner sees them (developers and administrators may read all).
-- It is saved as a draft whether or not it is validated or confirmed; the
-- Candidates tab opens only once status is 'confirmed'.
--   genome_*     the UniProt proteome the user chose as the source organism's
--                genome (genome_json keeps the UniProt record as it was when
--                chosen, and what the user typed to find it)
--   model_*      the 3D model of the target, if any: where it came from (a PDB
--                entry, the AlphaFold DB, a model predicted with ABCFold, an
--                uploaded file), its id and version, the stored file (relative
--                to the project folder) with its checksum, the chains read
--                from it, and which of the target's chains it was matched
--                to. model_state is 'selected' until the user accepts it.
--   chimera_json the user's acknowledgement of a chimeric complex: the chains
--                that were not confirmed, the warning text shown, and when.
-- status 'draft' | 'confirmed'; free-form strings, not ENUMs (no migrations).
CREATE TABLE IF NOT EXISTS alphapulldown_targets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL DEFAULT '',
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  genome_upid VARCHAR(12) NULL,
  genome_organism VARCHAR(255) NULL,
  genome_tax_id INT NULL,
  genome_json MEDIUMTEXT NULL,
  model_source VARCHAR(20) NULL,
  model_id VARCHAR(60) NULL,
  model_version VARCHAR(60) NULL,
  model_file VARCHAR(255) NULL,
  model_filename VARCHAR(255) NULL,
  model_sha256 CHAR(64) NULL,
  model_bytes BIGINT NULL,
  model_state VARCHAR(20) NULL,
  model_json MEDIUMTEXT NULL,
  model_mapping_json MEDIUMTEXT NULL,
  model_fetched_at DATETIME NULL,
  model_accepted_at DATETIME NULL,
  -- Whose workspace holds the model file (whoever loaded it).
  model_user_id BIGINT NULL,
  validated_at DATETIME NULL,
  chimera_json MEDIUMTEXT NULL,
  confirmed_at DATETIME NULL,
  confirmed_by BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_target_project (project_id),
  KEY idx_target_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The chains of a target. sequence is what is used (the user's own text is
-- the golden rule); original_sequence is what UniProt had when the chain was
-- started from an accession (NULL for a sequence the user brought), so the
-- edits can be described. uniprot_json is the UniProt record as fetched: the
-- release it came from and its date, organism, taxon, proteomes, entry and
-- sequence versions. validation_* is the result of checking the chain against
-- the chosen genome ('matched', 'not_matched' or 'not_checked', and how).
CREATE TABLE IF NOT EXISTS alphapulldown_target_chains (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  target_id BIGINT NOT NULL,
  position INT NOT NULL,
  label VARCHAR(100) NOT NULL,
  origin VARCHAR(12) NOT NULL DEFAULT 'sequence',
  accession VARCHAR(30) NULL,
  copies INT NOT NULL DEFAULT 1,
  length INT NOT NULL,
  sequence MEDIUMTEXT NOT NULL,
  original_sequence MEDIUMTEXT NULL,
  edit_kind VARCHAR(12) NULL,
  edit_summary VARCHAR(500) NULL,
  uniprot_json MEDIUMTEXT NULL,
  validation_status VARCHAR(12) NULL,
  validation_json MEDIUMTEXT NULL,
  validated_at DATETIME NULL,
  UNIQUE KEY uniq_target_label (target_id, label),
  KEY idx_target_id (target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What happened to a target and when: saved, checked against the genome,
-- model loaded or accepted, chimera acknowledged, confirmed. The dates the
-- methods text needs, kept even when a later edit reopens the target.
CREATE TABLE IF NOT EXISTS alphapulldown_target_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  target_id BIGINT NOT NULL,
  user_id BIGINT NULL,
  event VARCHAR(40) NOT NULL,
  detail_json TEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_target_events (target_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A project owns one set of proteins and ties the three stages together
-- (sequences -> MSA -> co-folding). project_number is per-owner sequential
-- (1, 2, 3, ...), shown as "P<number>" and used to name the project's own
-- folder under the user's workspace (module-AlphaPulldown/P<number>) - not
-- the same as id, which is global across every user.
CREATE TABLE IF NOT EXISTS alphapulldown_projects (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT NOT NULL,
  project_number INT NOT NULL,
  name VARCHAR(255) NOT NULL,
  -- 'pulldown' (baits x candidates), 'all_vs_all' or 'homo_oligomer'.
  -- Free-form, not ENUM, for the same no-migrations reason as above.
  mode VARCHAR(20) NOT NULL DEFAULT 'pulldown',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  -- Projects belong to the Science module. This row only links one user's
  -- rows (and workspace folder P<project_number>) to a Science project; NULL
  -- = a project from before the move, still to be moved.
  science_project_id BIGINT NULL,
  -- 1 while a moved project's targets and runs are not all listed on its
  -- Science project's page yet.
  items_pending TINYINT NOT NULL DEFAULT 0,
  -- Whose storage this link's files are in when that is not the link's own
  -- user (the project owner's, for a member who works in somebody else's
  -- project). NULL: the link's own user's workspace, in P<project_number>.
  storage_user_id BIGINT NULL,
  UNIQUE KEY uniq_owner_project_number (owner_id, project_number),
  KEY idx_science_project (science_project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The proteins chosen for a project - only the selected ones, never a whole
-- proteome (those live once in the shared library). proteome_id/accession
-- tie a protein picked from a library proteome to that exact proteome
-- version; they are NULL for pasted or single-UniProt sequences.
-- role: 'bait' or 'candidate' for pulldown, 'all' for all_vs_all and
-- homo_oligomer. name is the AlphaPulldown-safe identifier (it becomes the
-- feature file name and the entry in the protein-list files).
CREATE TABLE IF NOT EXISTS alphapulldown_project_sequences (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT NOT NULL,
  role VARCHAR(20) NOT NULL,
  name VARCHAR(255) NOT NULL,
  -- 'uniprot', 'proteome' or 'paste' - where the sequence came from.
  source VARCHAR(20) NOT NULL DEFAULT 'paste',
  description VARCHAR(500) NULL,
  length INT NOT NULL,
  sequence MEDIUMTEXT NOT NULL,
  -- Copy number inside the complex (homo-oligomer state); 1 for a monomer.
  copies INT NOT NULL DEFAULT 1,
  proteome_id BIGINT NULL,
  accession VARCHAR(30) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_project_role_name (project_id, role, name),
  KEY idx_project_id (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per MSA run: a single Slurm job that searches the project's
-- proteins (see backend/services/msaPlan.js). The run's own folder
-- (run_dir, relative to the project folder) holds the scripts, the per-protein
-- logs and timings.tsv; protein names live only there and in the project's
-- own sequences, never in this table. method/hardware/cpus snapshot what was
-- asked for so the run's speed samples stay correct if Setup changes later.
-- speed_ingested_at is the private-side marker that this run's timings were
-- already copied (anonymised) into alphapulldown_speed_samples.
CREATE TABLE IF NOT EXISTS alphapulldown_msa_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  run_dir VARCHAR(255) NOT NULL,
  slurm_job_id VARCHAR(40) NULL,
  -- Slurm's own state words (PENDING, RUNNING, COMPLETED, ...); PREPARING
  -- while the files are being written, before the job is submitted.
  state VARCHAR(30) NOT NULL DEFAULT 'PREPARING',
  total INT NOT NULL,
  to_do INT NOT NULL,
  parallel INT NOT NULL,
  redo TINYINT(1) NOT NULL DEFAULT 0,
  method VARCHAR(50) NOT NULL DEFAULT '',
  hardware VARCHAR(100) NOT NULL DEFAULT '',
  -- Everything needed to write the methods of this run: which proteome
  -- versions and feature sets it used, the settings, and (added when the job
  -- ends) the software and database versions the job itself recorded. The
  -- same text is in provenance.json in the run's folder. See provenance.js.
  provenance_json MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  speed_ingested_at DATETIME NULL,
  KEY idx_project_id (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per co-folding run: a batch of bait-candidate pairs, each folded by
-- its own ABCFold job (through the ABCFold module, see
-- backend/services/abcfoldClient.js). max_parallel snapshots how many of them
-- may be in flight at once; the other columns snapshot the options asked for
-- so the run's speed samples stay correct if the defaults change later.
-- method/hardware are the labels the run's samples are filed under.
CREATE TABLE IF NOT EXISTS alphapulldown_cofold_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  total INT NOT NULL,
  max_parallel INT NOT NULL,
  model_seeds INT NOT NULL DEFAULT 1,
  -- 'default' (leave it to the ABCFold module's own setting), 'yes' or 'no'.
  mmseqs2 VARCHAR(10) NOT NULL DEFAULT 'default',
  templates TINYINT(1) NOT NULL DEFAULT 0,
  gpu_count INT NOT NULL DEFAULT 1,
  -- 1 = hand ABCFold the MSA file from the MSA stage where there is one.
  reuse_msa TINYINT(1) NOT NULL DEFAULT 0,
  method VARCHAR(50) NOT NULL DEFAULT '',
  hardware VARCHAR(100) NOT NULL DEFAULT '',
  -- The proteome versions and feature sets of the project's proteins when the
  -- run was created, plus the options asked for (see provenance.js).
  provenance_json MEDIUMTEXT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  cancelled_at DATETIME NULL,
  KEY idx_project_id (project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One row per pair of a co-folding run. bait_name/cand_name are the project's
-- own protein names (cand_name is NULL for a homo-oligomer, which folds one
-- protein alone); they live here and never in the speed samples. state is
-- QUEUED (not submitted yet), SUBMITTING, SUBMIT_FAILED, or - once ABCFold's
-- job exists - Slurm's own state words. abcfold_job_id/slurm_job_id are the
-- ids the ABCFold module answered with. speed_ingested_at is the private-side
-- marker that this pair's timings were copied (anonymised) into
-- alphapulldown_speed_samples.
CREATE TABLE IF NOT EXISTS alphapulldown_cofold_items (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  project_id BIGINT NOT NULL,
  bait_name VARCHAR(255) NOT NULL,
  cand_name VARCHAR(255) NULL,
  len_a INT NOT NULL,
  len_b INT NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'QUEUED',
  attempts INT NOT NULL DEFAULT 0,
  last_error VARCHAR(500) NULL,
  abcfold_job_id VARCHAR(40) NULL,
  slurm_job_id VARCHAR(40) NULL,
  claimed_at DATETIME NULL,
  checked_at DATETIME NULL,
  slurm_submitted_at DATETIME NULL,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  speed_ingested_at DATETIME NULL,
  KEY idx_run_state (run_id, state),
  KEY idx_project_pair (project_id, bait_name, cand_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Anonymised speed samples: how long one MSA search or one co-folding job
-- took for a given size on given hardware. Shared by every user of this
-- module and used to estimate future runs; each finished job adds one row.
-- Deliberately holds NO owner, project, job, accession, protein name,
-- sequence or timestamp finer than a day - only sizes, a method label, a
-- hardware label, timings and an outcome. The link between a private job
-- and the sample it produced lives only on the private side (the
-- speed_ingested_at column on the MSA run and co-folding item rows), so a sample cannot be traced back to anyone. There is
-- intentionally no route that lets a client write here: rows come only from
-- backend/services/speedRecorder.js, from jobs this module itself observed.
-- stage: 'msa' (one protein, len_b NULL), 'fold' (one complex of one or two
-- proteins, total_len = all chains together) or 'screen' (one fold of a screen,
-- len_a = all its chains together, len_b NULL; method like 'af3-s1-d5-r10' =
-- seeds, samples per seed, recycles; hardware like 'gpu-a100-1' = the Slurm gres).
-- method: short label of what was run (e.g. 'mmseqs2' or 'local' for the MSA
-- stage); hardware: short label of where (e.g. 'partition/8cpu').
CREATE TABLE IF NOT EXISTS alphapulldown_speed_samples (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  stage VARCHAR(10) NOT NULL,
  len_a INT NOT NULL,
  len_b INT NULL,
  total_len INT NOT NULL,
  method VARCHAR(50) NOT NULL DEFAULT '',
  hardware VARCHAR(100) NOT NULL DEFAULT '',
  -- 'ok', 'oom', 'timeout' or 'failed'. Only 'ok' rows give a duration;
  -- the others are kept to flag sizes that tend not to finish.
  outcome VARCHAR(10) NOT NULL DEFAULT 'ok',
  run_seconds INT NOT NULL,
  queue_seconds INT NULL,
  sampled_on DATE NOT NULL,
  KEY idx_stage_class (stage, method, hardware, total_len)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Proteome downloads into the shared library: what was asked, how far it got,
-- how it ended. A download runs in the backend, so it goes on when the person
-- leaves the page; this table lets the page show it again. A download that was
-- still running when the backend stopped is marked 'interrupted' at start-up.
-- variant: 'canonical' (one sequence per gene) or 'isoforms'.
CREATE TABLE IF NOT EXISTS alphapulldown_library_downloads (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  upid VARCHAR(12) NOT NULL,
  variant VARCHAR(12) NOT NULL DEFAULT 'canonical',
  organism VARCHAR(255) NOT NULL DEFAULT '',
  state VARCHAR(20) NOT NULL DEFAULT 'downloading',
  phase VARCHAR(40) NOT NULL DEFAULT '',
  bytes BIGINT NOT NULL DEFAULT 0,
  estimated_bytes BIGINT NOT NULL DEFAULT 0,
  entries INT NOT NULL DEFAULT 0,
  expected_entries INT NOT NULL DEFAULT 0,
  release_name VARCHAR(10) NOT NULL DEFAULT '',
  message VARCHAR(1000) NOT NULL DEFAULT '',
  already_held TINYINT(1) NOT NULL DEFAULT 0,
  started_by BIGINT NULL,
  started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  finished_at DATETIME NULL,
  KEY idx_download_upid (upid, variant)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Saved lists of candidate proteins to screen against a bait. A list belongs
-- to the Science project (science_project_id, NULL for a bait with no project
-- yet) and can be used for every bait of the project that has its genome;
-- target_id is the bait it was made on. Names are unique within a project
-- (kept by the routes: the key below is the older per-bait one). definition_json
-- is every filter and setting as the user left them; result_json is what they
-- gave when the list was saved (the counts after each step, the proteome and
-- annotation versions, the bait's own proteins and every row), so the list and
-- its methods text stay as they were even if the library changes later.
-- bait_signature tells whether the bait's chains or genome changed since.
CREATE TABLE IF NOT EXISTS alphapulldown_candidate_lists (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  target_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL,
  proteome_id BIGINT NOT NULL,
  upid VARCHAR(12) NOT NULL,
  release_name VARCHAR(10) NOT NULL,
  subset VARCHAR(10) NOT NULL DEFAULT 'all',
  entries INT NOT NULL DEFAULT 0,
  reviewed INT NOT NULL DEFAULT 0,
  unreviewed INT NOT NULL DEFAULT 0,
  bait_signature CHAR(64) NOT NULL DEFAULT '',
  definition_json MEDIUMTEXT NOT NULL,
  result_json MEDIUMTEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  science_project_id BIGINT NULL,
  UNIQUE KEY uniq_candidate_name (target_id, name),
  KEY idx_candidate_target (target_id),
  KEY idx_candidate_science_project (science_project_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Precomputing the features of a whole proteome into the shared library, one
-- row per feature set, shared by everyone allowed to run it. status is what
-- was last asked for: 'running' or 'stopped'.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  proteome_id BIGINT NOT NULL,
  set_key VARCHAR(120) NOT NULL,
  scope VARCHAR(10) NOT NULL DEFAULT 'all',
  -- NULL: every protein of the scope; else a timing test of this many
  sample_size INT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'running',
  -- 'features' searches what is missing; 'templates' redoes the templates of
  -- the features older than `since`.
  mode VARCHAR(12) NOT NULL DEFAULT 'features',
  since DATETIME NULL,
  created_by BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_feature_run_set (set_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One Slurm job (a batch of proteins) of a run, submitted by user_id from a
-- folder in that user's workspace. state: WAITING (not sent yet), NOT_SENT,
-- REFUSED, UNKNOWN (may be queued) or Slurm's own state.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  run_dir VARCHAR(300) NOT NULL DEFAULT '',
  names_json MEDIUMTEXT NOT NULL,
  cpus INT NOT NULL DEFAULT 1,
  method VARCHAR(50) NOT NULL DEFAULT '',
  hardware VARCHAR(100) NOT NULL DEFAULT '',
  slurm_job_id VARCHAR(20) NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'WAITING',
  message VARCHAR(600) NOT NULL DEFAULT '',
  ingested TINYINT(1) NOT NULL DEFAULT 0,
  -- times other work took the job's place and it was put back in the queue
  requeues INT NOT NULL DEFAULT 0,
  -- when (seconds) Slurm first called it preempted; 0 when it does not
  preempted_since BIGINT NOT NULL DEFAULT 0,
  -- the run's mode when the job was made
  mode VARCHAR(12) NOT NULL DEFAULT 'features',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_feature_job_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The Slurm jobs of a project's MSA run, one for each protein still to search
-- (protein_index: its position in the run's msa_input.fasta). state is Slurm's
-- word, or WAITING while the job is not sent yet (it is sent as the run's
-- limit of jobs in Slurm together allows). work_dir is the job's own folder.
CREATE TABLE IF NOT EXISTS alphapulldown_msa_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  protein_index INT NOT NULL,
  length INT NOT NULL DEFAULT 0,
  work_dir VARCHAR(600) NOT NULL,
  job_name VARCHAR(60) NOT NULL DEFAULT '',
  science_project_id BIGINT NULL,
  slurm_job_id VARCHAR(40) NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'WAITING',
  message VARCHAR(300) NOT NULL DEFAULT '',
  UNIQUE KEY uniq_msa_job (run_id, protein_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Which MSA method and which set (store folder) each run used, for every kind of run
-- (msa-run, precompute, screen, model). A run with no row here was made with jackhmmer.
CREATE TABLE IF NOT EXISTS alphapulldown_run_msa (
  run_kind VARCHAR(20) NOT NULL,
  run_id BIGINT NOT NULL,
  method VARCHAR(20) NOT NULL DEFAULT 'jackhmmer',
  store_key VARCHAR(120) NOT NULL DEFAULT '',
  extra_json TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (run_kind, run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Where the claim on a protein's sequence is (the file the job that searches it
-- makes in the shared store), for the jobs of a project's MSA run: the sender
-- does not send a job for a sequence another job is already searching.
CREATE TABLE IF NOT EXISTS alphapulldown_msa_job_claims (
  run_id BIGINT NOT NULL,
  protein_index INT NOT NULL,
  claim_file VARCHAR(900) NOT NULL,
  PRIMARY KEY (run_id, protein_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What a precompute job's folder is written from, kept for the jobs whose folder
-- is not written yet (a proteome has one Slurm job for each protein, thousands
-- of them: the folder of a job is made when the job is about to be sent, and
-- this row is deleted then).
CREATE TABLE IF NOT EXISTS alphapulldown_feature_job_inputs (
  job_id BIGINT NOT NULL PRIMARY KEY,
  input_json LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Every Slurm job that worked on a batch, whoever sent it (the module, or a
-- person who sent the batch's submit.sh again by hand), with how it ended.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_attempts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  job_id BIGINT NOT NULL,
  slurm_job_id VARCHAR(20) NOT NULL,
  -- 1 when the module sent it (its own cancel reaches it)
  by_module TINYINT(1) NOT NULL DEFAULT 0,
  state VARCHAR(30) NOT NULL DEFAULT '',
  partition_name VARCHAR(60) NOT NULL DEFAULT '',
  node VARCHAR(100) NOT NULL DEFAULT '',
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  -- seconds of searching that were cut off when it was stopped from outside
  lost_seconds INT NOT NULL DEFAULT 0,
  UNIQUE KEY uniq_feature_attempt (job_id, slurm_job_id),
  KEY idx_feature_attempt_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- What happened to each protein in each job that took it up.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_results (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  job_id BIGINT NOT NULL,
  name VARCHAR(120) NOT NULL,
  length INT NOT NULL,
  status VARCHAR(12) NOT NULL,
  seconds INT NOT NULL DEFAULT 0,
  exit_code INT NOT NULL DEFAULT 0,
  node VARCHAR(100) NOT NULL DEFAULT '',
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  error VARCHAR(600) NOT NULL DEFAULT '',
  UNIQUE KEY uniq_feature_result (job_id, name),
  KEY idx_feature_result_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A protein a batch failed on is tried once more in a job of its own (job_id):
-- one try per failure, and a job that is such a try is not tried again.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_retries (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  from_job_id BIGINT NOT NULL,
  job_id BIGINT NOT NULL DEFAULT 0,
  name VARCHAR(120) NOT NULL,
  memory_mb INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_feature_retry (from_job_id, name),
  KEY idx_feature_retry_run (run_id),
  KEY idx_feature_retry_job (job_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Who started, stopped or resumed a run, and when.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  action VARCHAR(20) NOT NULL,
  detail VARCHAR(600) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_feature_event_run (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A message line of the Precompute progress table that someone cleared (kind: failure, preemption or problem). It is
-- hidden for everybody until its count grows past `seen` (a failure line is told by its reason, a problem line by its
-- text). Only the line is hidden: the counts, the jobs and the events stay.
CREATE TABLE IF NOT EXISTS alphapulldown_feature_run_cleared (
  run_id BIGINT NOT NULL,
  kind VARCHAR(12) NOT NULL,
  reason_key CHAR(40) NOT NULL,
  reason TEXT NULL,
  seen INT NOT NULL DEFAULT 0,
  cleared_by BIGINT NOT NULL,
  cleared_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (run_id, kind, reason_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One update or check of a genetic database: who started it, when and how it
-- ended. The work and its progress are in the database folder (job_dir).
CREATE TABLE IF NOT EXISTS alphapulldown_database_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  database_id VARCHAR(40) NOT NULL,
  database_group VARCHAR(40) NOT NULL,
  kind VARCHAR(10) NOT NULL,
  user_id BIGINT NOT NULL,
  job_dir VARCHAR(60) NOT NULL DEFAULT '',
  state VARCHAR(10) NOT NULL DEFAULT 'running',
  result VARCHAR(600) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The AlphaPulldown step's screen: a bait folded with every candidate of one
-- saved list, in the stoichiometries (patterns) the user chose. One row per
-- screen; its folds are in alphapulldown_screen_folds, and the GPU jobs that
-- do them (batches) in alphapulldown_screen_batches. The run's own folder is
-- <workspace>/.../P<n>/screen/screen-<id>/. project_id is the user's link row.
CREATE TABLE IF NOT EXISTS alphapulldown_screens (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  project_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  target_id BIGINT NOT NULL,
  list_id BIGINT NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  run_dir VARCHAR(255) NOT NULL DEFAULT '',
  predictor VARCHAR(20) NOT NULL DEFAULT 'alphafold3',
  patterns_json TEXT NOT NULL,
  options_json TEXT NOT NULL,
  max_residues INT NOT NULL DEFAULT 0,
  provenance_json MEDIUMTEXT NULL,
  speed_ingested_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_screen_project (project_id),
  KEY idx_screen_target (target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One fold. spec is the line AlphaPulldown reads ("name,copies;name,copies");
-- state is pending, running, done, failed, oom or too_big; scores_json holds
-- the numbers read from the finished fold, outside_genome whether a candidate
-- is not a protein of the bait's proteome.
CREATE TABLE IF NOT EXISTS alphapulldown_screen_folds (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  screen_id BIGINT NOT NULL,
  ord INT NOT NULL,
  batch_id BIGINT NULL,
  pattern VARCHAR(120) NOT NULL DEFAULT '',
  candidate VARCHAR(100) NULL,
  control VARCHAR(10) NULL,
  spec VARCHAR(2000) NOT NULL,
  chains_json TEXT NOT NULL,
  residues INT NOT NULL DEFAULT 0,
  outside_genome TINYINT(1) NOT NULL DEFAULT 0,
  state VARCHAR(10) NOT NULL DEFAULT 'pending',
  seconds INT NULL,
  scores_json MEDIUMTEXT NULL,
  UNIQUE KEY uniq_screen_fold (screen_id, ord),
  KEY idx_fold_batch (batch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One GPU job: a share of a screen's folds, in its own folder
-- batch-<n>/. state is Slurm's own word (PREPARING before it is submitted).
CREATE TABLE IF NOT EXISTS alphapulldown_screen_batches (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  screen_id BIGINT NOT NULL,
  seq INT NOT NULL,
  slurm_job_id VARCHAR(40) NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'PREPARING',
  folds INT NOT NULL,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  UNIQUE KEY uniq_screen_batch (screen_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The folds of a screen chosen to go on to ABCFold. One row per screen: the
-- rule that chose them (rule_json), the hand changes (added_json, removed_json)
-- and the resulting fold numbers (members_json), so the choice can be repeated.
CREATE TABLE IF NOT EXISTS alphapulldown_shortlists (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  screen_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  rule_json TEXT NOT NULL,
  added_json TEXT NOT NULL,
  removed_json TEXT NOT NULL,
  members_json MEDIUMTEXT NOT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_shortlist_screen (screen_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- A modelling run: the shortlisted folds of a screen, each sent to the ABCFold
-- module as one job that runs the chosen engines.
CREATE TABLE IF NOT EXISTS alphapulldown_model_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  screen_id BIGINT NOT NULL,
  owner_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL DEFAULT '',
  engines_json VARCHAR(300) NOT NULL,
  options_json VARCHAR(500) NOT NULL,
  cancelled_at DATETIME NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_model_run_screen (screen_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- One ABCFold job of a modelling run. state is the ABCFold module's word
-- (Slurm's own, or queued), QUEUED/SUBMITTING while it is not yet sent, or
-- SUBMIT_FAILED. scores_json holds the numbers read from its scores route.
CREATE TABLE IF NOT EXISTS alphapulldown_model_jobs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT NOT NULL,
  fold_ord INT NOT NULL,
  state VARCHAR(30) NOT NULL DEFAULT 'UNSENT',
  abcfold_job_id VARCHAR(40) NULL,
  slurm_job_id VARCHAR(40) NULL,
  attempts INT NOT NULL DEFAULT 0,
  claimed_at DATETIME NULL,
  last_error VARCHAR(1000) NULL,
  scores_json MEDIUMTEXT NULL,
  started_at DATETIME NULL,
  ended_at DATETIME NULL,
  checked_at DATETIME NULL,
  UNIQUE KEY uniq_model_job (run_id, fold_ord)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

