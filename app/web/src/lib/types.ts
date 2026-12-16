export type {
  AuthStatus,
  ChatAttachment,
  ChatMessage,
  ConversationListResponse,
  ConversationRecord,
  ConversationSummary,
  ExecutionMode,
  HostAppVersionInfo,
  ModelOption,
  PendingApprovalItem,
  SandboxStatus,
  SessionRuntimeState,
  SlashCommandItem,
  ToolEvent,
  WorkbenchHealthStatus as HealthStatus,
  WorkbenchNotificationControl,
  WorkbenchVersionInfo,
  WorkspaceFileItem,
} from "@ag-workbench/types";
export type { BrowserIconStatus } from "@ag-workbench/utils/browserStatusIcon";

export type EnvName = "sbx" | "dev" | "uat" | "prod";
export const ENV_ORDER: EnvName[] = ["sbx", "dev", "uat", "prod"];
export const ENV_LABELS: Record<EnvName, string> = {
  sbx: "Sandbox",
  dev: "DEV",
  uat: "UAT",
  prod: "PROD",
};

export type TargetEnv = EnvName;
export type DeployMode = "auto" | "direct_push" | "promote" | "promote_from_dev";

export interface EnvGitSummary {
  env: EnvName;
  path: string;
  exists: boolean;
  branch: string | null;
  dirty_count: number;
  unpushed_count: number;
  remote_url: string | null;
}

export interface EnvEvalBrief {
  suite_count: number;
  default_suite_id: string | null;
  default_suite_name: string | null;
  endpoint: string | null;
  total_cases: number;
  evaluated_cases: number;
  pass_count: number;
  partial_count: number;
  fail_count: number;
  score_pct: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  active_env: EnvName;
  path: string;
  exists: boolean;
  environments: Partial<Record<EnvName, string>>;
  configured_envs: EnvName[];
  env_endpoints?: Partial<Record<EnvName, Record<string, unknown>>>;
  env_git: Partial<Record<EnvName, EnvGitSummary>>;
  env_eval: Partial<Record<EnvName, EnvEvalBrief>>;
  branch: string | null;
  dirty_count: number;
  unpushed_count: number;
}

export interface GitChangedFile {
  status: string;
  path: string;
}

export interface WorkspaceGitInfo {
  is_git_repo: boolean;
  git_toplevel: string | null;
  service_subpath: string;
  branch: string | null;
  remote_url: string | null;
  changed_files: GitChangedFile[];
  unpushed_commits: string[];
  diff: string;
  env?: EnvName;
}

export interface DeployFileItem {
  path: string;
  status: string;
  protected: boolean;
  reason?: string | null;
}

export interface CompareEnvsResult {
  source_env: EnvName;
  target_env: EnvName;
  source_path: string;
  target_path: string;
  source_branch: string | null;
  target_branch: string | null;
  in_sync: boolean;
  changed_files: DeployFileItem[];
  protected_files: DeployFileItem[];
  target_only_files: string[];
  diff: string;
  diff_truncated: boolean;
}

export interface DeployPreview {
  target_env: TargetEnv;
  source_env: TargetEnv | null;
  mode: "direct_push" | "promote" | "promote_from_dev";
  workspace_id: string;
  workspace_name: string;
  repo_toplevel: string | null;
  service_subpath: string;
  branch: string | null;
  source_branch?: string | null;
  remote_url: string | null;
  changed_files: DeployFileItem[];
  protected_files: DeployFileItem[];
  target_only_files?: string[];
  unpushed_commits: string[];
  diff: string;
  can_deploy: boolean;
  blocking_reason: string | null;
  suggested_commit_message: string;
  has_direct_target_changes?: boolean;
  direct_target_files?: string[];
  has_direct_uat_changes?: boolean;
  direct_uat_files?: string[];
  overlap_conflict_files?: string[];
  available_source_envs?: EnvName[];
}

export interface DeployResult {
  ok: boolean;
  target_env: TargetEnv;
  source_env?: TargetEnv | null;
  commit_sha: string | null;
  branch: string;
  remote_url: string | null;
  pushed_files: string[];
  logs: string[];
}

export interface PullPreview {
  target_env: TargetEnv;
  workspace_id: string;
  workspace_name: string;
  repo_toplevel: string | null;
  service_subpath: string;
  branch: string | null;
  remote_url: string | null;
  ahead_count: number;
  behind_count: number;
  incoming_commits: string[];
  changed_files: DeployFileItem[];
  local_dirty_files: string[];
  repo_dirty_files: string[];
  diff: string;
  can_pull: boolean;
  requires_rebase_autostash: boolean;
  blocking_reason: string | null;
}

export interface PullResult {
  ok: boolean;
  target_env: TargetEnv;
  branch: string;
  remote_url: string | null;
  before_sha: string | null;
  after_sha: string | null;
  pulled_commits_count: number;
  updated_files: string[];
  logs: string[];
}

export interface EvalAttachment {
  name: string;
  mime_type?: string;
  fixture_id?: string;
  url?: string;
  gcs_uri?: string;
  path?: string;
  relpath?: string;
  size_bytes?: number;
}

export interface EvalToolCall {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
  response?: Record<string, unknown> | unknown;
  author?: string;
}

export interface EvalSlideImage {
  slide?: number;
  index?: number;
  filename: string;
  path?: string;
  url?: string;
  mime_type?: string;
  renderer?: string;
  width?: number;
  height?: number;
  size_bytes?: number;
}

export interface EvalPptxShape {
  name: string;
  type: string;
  geom?: string;
  placeholder?: string;
  left_in: number;
  top_in: number;
  width_in: number;
  height_in: number;
  fill_hex?: string;
  text?: string;
  fonts?: string[];
  font_sizes_pt?: number[];
  text_colors?: string[];
  rows?: number;
  cols?: number;
  media?: string;
  image_px?: [number, number] | null;
}

export interface EvalPptxSlide {
  slide: number;
  title: string;
  background_hex?: string;
  text: string;
  word_count: number;
  shape_count: number;
  shapes: EvalPptxShape[];
  charts: Array<Record<string, unknown>>;
  tables: Array<Record<string, unknown>>;
  notes?: string;
  qa_warnings: string[];
}

export interface EvalPptxInspection {
  slide_count: number;
  slide_width_in: number;
  slide_height_in: number;
  aspect_ratio: string;
  fonts: string[];
  media_count: number;
  charts_count: number;
  tables_count: number;
  qa_warnings: string[];
  overlap_count: number;
  slides: EvalPptxSlide[];
  rendered_images?: EvalSlideImage[];
  python_repr?: string;
}

export interface EvalHtmlSlideMeta {
  slide: number;
  title: string;
  badges: string[];
  layout_detail?: string;
  custom_code?: string;
}

export interface EvalHtmlOptionMeta {
  option_id: string;
  label: string;
  summary: string;
  slides: EvalHtmlSlideMeta[];
}

export interface EvalHtmlInspection {
  options: EvalHtmlOptionMeta[];
}

export interface EvalOutputArtifact {
  kind: "pptx" | "html" | "image" | "pdf" | "docx" | "xlsx" | string;
  filename: string;
  mime_type?: string;
  size_bytes?: number;
  source_url?: string;
  local_path?: string;
  url?: string;
  error?: string;
  inspection_error?: string;
  pptx_inspection?: EvalPptxInspection;
  html_inspection?: EvalHtmlInspection;
  slide_images?: EvalSlideImage[];
}

export interface EvalFixtureMeta {
  fixture_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  project_id?: string | null;
  suite_id?: string | null;
  url: string;
  created_at?: number;
}

export interface EvalReview {
  status?: string;
  score?: number;
  notes?: string;
}

export interface EvalTurnResult {
  turn: number;
  question: string;
  expected?: string;
  expected_answer?: string;
  expected_behavior?: string;
  attachments?: EvalAttachment[];
  raw_response?: {
    text?: string;
    sources?: string[];
    error?: string;
    tool_events?: import("@ag-workbench/types").ToolEvent[];
    tool_calls?: EvalToolCall[];
    authors?: string[];
    state_deltas?: Array<Record<string, unknown>>;
    artifact_deltas?: Array<Record<string, unknown>>;
    artifacts?: EvalOutputArtifact[];
    session_state_summary?: Record<string, unknown>;
    verification_receipt?: Record<string, unknown>;
  };
  eval_review?: EvalReview;
  expectation_edited?: boolean;
  streaming?: boolean;
  reviewing?: boolean;
}

export interface PlaygroundTurn {
  turn: number;
  question: string;
  expected: string;
  expected_answer?: string;
  expected_behavior?: string;
  attachments?: EvalAttachment[];
  raw_response?: {
    text?: string;
    sources?: string[];
    error?: string;
    tool_events?: import("@ag-workbench/types").ToolEvent[];
  };
  eval_review?: EvalReview;
  streaming?: boolean;
  error?: string;
}

export type PlaygroundChatSseEvent =
  | { type: "session"; session_id: string; user_id?: string }
  | { type: "tool_event"; event: import("@ag-workbench/types").ToolEvent }
  | { type: "sources"; sources: string[] }
  | { type: "delta"; text: string }
  | {
      type: "done";
      session_id?: string | null;
      user_id?: string | null;
      raw_response: {
        text?: string;
        sources?: string[];
        error?: string;
        tool_events?: import("@ag-workbench/types").ToolEvent[];
      };
      error?: string | null;
    }
  | { type: "error"; detail: string };

export interface PlaygroundJudgeResponse {
  eval_review: EvalReview;
  turns: PlaygroundTurn[];
}

export interface PlaygroundPromoteResponse {
  ok: boolean;
  suite_id: string;
  job_id?: string | null;
  case: EvalCaseDetail;
  summary: EvalSummaryStats;
}

export type EvalCaseStatus = "PASS" | "PARTIAL" | "FAIL" | "PENDING";

export interface EvalCaseSummary {
  id: string;
  sort_order: number;
  first_question: string;
  turn_count: number;
  tags: string[];
  status: EvalCaseStatus;
  score: number | null;
  notes: string;
  updated_at: number | null;
  case_updated_at?: number | null;
  eval_updated_at?: number | null;
  has_edited_expectations?: boolean;
  archived?: boolean;
  archived_at?: number | null;
  job_id: string | null;
  run_name?: string | null;
  run_number?: number | null;
  runs_count?: number;
  run_pass_count?: number;
  run_partial_count?: number;
  run_fail_count?: number;
  mean_score?: number | null;
  stddev_score?: number;
  is_flaky?: boolean;
  live_progress?: EvalCaseProgress | null;
}

export interface EvalCaseIteration {
  run_index: number;
  status: string;
  score: number;
  notes: string;
  eval_review: EvalReview;
  turns: EvalTurnResult[];
  updated_at: number | null;
  live_stage?: string | null;
  current_turn?: number | null;
  total_turns?: number | null;
  started_at?: number | null;
}

export interface EvalCaseDetail {
  id: string;
  suite_id: string;
  sort_order: number;
  turn_count: number;
  tags: string[];
  eval_review: EvalReview;
  turns: EvalTurnResult[];
  job_id: string | null;
  run_name?: string | null;
  run_number?: number | null;
  updated_at: number | null;
  case_updated_at?: number | null;
  eval_updated_at?: number | null;
  has_edited_expectations?: boolean;
  archived?: boolean;
  archived_at?: number | null;
  runs_count?: number;
  run_pass_count?: number;
  run_partial_count?: number;
  run_fail_count?: number;
  mean_score?: number | null;
  stddev_score?: number;
  is_flaky?: boolean;
  iterations?: EvalCaseIteration[];
}

export interface EvalCaseHistoryItem {
  job_id: string;
  run_name?: string;
  run_number?: number | null;
  case_id: string;
  run_status: string;
  runs_requested: number;
  git_sha: string;
  pinned: boolean;
  started_at: number | null;
  finished_at: number | null;
  status: EvalCaseStatus;
  score: number | null;
  mean_score: number | null;
  stddev_score: number;
  notes: string;
  runs_count: number;
  evaluated_runs: number;
  run_pass_count: number;
  run_partial_count: number;
  run_fail_count: number;
  updated_at: number | null;
}

export interface EvalCaseHistoryResponse {
  env: EnvName;
  suite_id: string;
  suite_name: string;
  case_id: string;
  history: EvalCaseHistoryItem[];
}

export interface EvalPerRunStat {
  run_index: number;
  evaluated_cases: number;
  pass_count: number;
  partial_count: number;
  fail_count: number;
  score_pct: number;
}

export interface EvalSummaryStats {
  job_id?: string | null;
  total_cases: number;
  archived_cases?: number;
  evaluated_cases: number;
  pass_count: number;
  partial_count: number;
  fail_count: number;
  flaky_count?: number;
  total_score: number;
  score_pct: number;
  mean_score_pct?: number;
  stddev_score_pct?: number;
  pass_at_k_count?: number;
  pass_at_k_pct?: number;
  pass_all_k_count?: number;
  pass_all_k_pct?: number;
  runs_requested?: number;
  completed_runs?: number;
  completed_iterations?: number;
  per_run?: EvalPerRunStat[];
  failing_ids: string[];
  updated_at?: number | null;
}

export interface EvalCasesArchiveResponse {
  ok: boolean;
  updated_count: number;
  case_ids: string[];
  archived_at?: number | null;
  summary: EvalSummaryStats;
}

export interface EvalSuiteSummary {
  id: string;
  project_id: string;
  env: EnvName;
  slug: string;
  name: string;
  description: string;
  endpoint: string;
  source_xlsx_name: string | null;
  is_default: boolean;
  next_run_number?: number;
  total_cases: number;
  archived_cases?: number;
  evaluated_cases: number;
  pass_count: number;
  partial_count: number;
  fail_count: number;
  total_score: number;
  score_pct: number;
  last_eval_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface EvalActiveSuiteMeta {
  id: string;
  slug: string;
  name: string;
  description: string;
  endpoint: string;
  source_xlsx_name: string | null;
  is_default: boolean;
  next_run_number?: number;
  has_template_xlsx: boolean;
  excel_mapping: Record<string, unknown>;
  updated_at: number;
}

export interface EvalSuiteFull {
  id: string;
  project_id: string;
  env: EnvName;
  slug: string;
  name: string;
  description: string;
  config: Record<string, unknown>;
  rubric_md: string;
  excel_mapping: Record<string, unknown>;
  source_xlsx_name: string | null;
  is_default: boolean;
  next_run_number?: number;
  created_at: number;
  updated_at: number;
}

export interface EvalRunRecord {
  job_id: string;
  project_id: string;
  env: EnvName;
  suite_id: string;
  name?: string;
  run_number?: number;
  status: string;
  exit_code: number | null;
  endpoint: string;
  summary: Partial<EvalSummaryStats>;
  runs_requested?: number;
  case_ids_filter?: string;
  pinned?: boolean;
  git_sha?: string;
  triggered_by?: string;
  started_at: number;
  finished_at: number | null;
}

export interface EvalRunCompareCaseDiff {
  case_id: string;
  first_question?: string;
  archived?: boolean;
  base_status: string;
  target_status: string;
  base_score: number | null;
  target_score: number | null;
  score_delta: number | null;
  base_runs: number;
  target_runs: number;
  base_pass_count: number;
  target_pass_count: number;
  base_run_statuses?: string[];
  target_run_statuses?: string[];
  base_notes?: string;
  target_notes?: string;
}

export interface EvalRunCompareResult {
  suite_id: string;
  base_run: EvalRunRecord;
  target_run: EvalRunRecord;
  score_delta_pct: number;
  regressions: EvalRunCompareCaseDiff[];
  improvements: EvalRunCompareCaseDiff[];
  unchanged?: EvalRunCompareCaseDiff[];
  only_in_base?: EvalRunCompareCaseDiff[];
  only_in_target?: EvalRunCompareCaseDiff[];
  unchanged_count: number;
  common_cases_count?: number;
  scope_mismatch?: boolean;
}

export interface EvalJobMeta {
  job_id: string;
  suite_id: string;
  name?: string;
  run_number?: number;
  status: string;
  runs_requested: number;
  case_ids_filter: string;
  triggered_by?: string;
  total_cases: number;
  total_iterations: number;
  completed_iterations: number;
  started_at: number | null;
  finished_at: number | null;
  active_cases_count: number;
}

export interface EvalOverview {
  project_id: string;
  project_name: string;
  env: EnvName;
  suites_total: number;
  suites: EvalSuiteSummary[];
  active_suite: EvalActiveSuiteMeta | null;
  selected_job_id?: string | null;
  active_jobs?: EvalJobMeta[];
  has_config: boolean;
  has_questions: boolean;
  has_results: boolean;
  has_template_xlsx: boolean;
  config: Record<string, unknown> | null;
  rubric_preview: string;
  questions_count: number;
  summary: EvalSummaryStats;
  cases: EvalCaseSummary[];
  cases_total: number;
  cases_has_more: boolean;
  runs: EvalRunRecord[];
  results_updated_at: number | null;
}

export interface InspectXlsxSampleRow {
  row: number;
  cells: Record<string, string>;
}

export interface InspectXlsxSheetDetail {
  name: string;
  non_empty_rows: number;
  sample_rows: InspectXlsxSampleRow[];
}

export interface InspectXlsxResponse {
  filename: string;
  sheets: string[];
  details: InspectXlsxSheetDetail[];
  suggested_mapping: Record<string, unknown>;
}

export interface EvalCaseProgress {
  case_id: string;
  run_index: number;
  total_runs: number;
  case_index: number;
  total_cases: number;
  stage:
    | "started"
    | "creating_session"
    | "running_turn"
    | "inspecting_artifacts"
    | "judging"
    | string;
  current_turn?: number | null;
  total_turns?: number | null;
  started_at?: number | null;
}

export interface EvalLiveTurnState {
  case_id: string;
  run_index: number;
  turn: number;
  question: string;
  expected?: string;
  expected_answer?: string;
  expected_behavior?: string;
  attachments?: EvalAttachment[];
  text: string;
  sources: string[];
  tool_events: import("@ag-workbench/types").ToolEvent[];
  error?: string | null;
  eval_review?: EvalReview | null;
  streaming: boolean;
  reviewing?: boolean;
}

export interface EvalLiveIterationReview {
  case_id: string;
  run_index: number;
  status: EvalCaseStatus;
  score: number;
  notes: string;
  updated_at: number;
}

export interface EvalLiveCaseSummaryResult {
  status: EvalCaseStatus;
  score: number | null;
  notes: string;
  runs_count: number;
  run_pass_count: number;
  run_partial_count: number;
  run_fail_count: number;
  mean_score: number | null;
  stddev_score: number;
  is_flaky: boolean;
  updated_at: number | null;
}

export interface EvalLiveCaseResultEntry {
  case_id: string;
  case_summary: EvalLiveCaseSummaryResult;
  iterations: EvalLiveIterationReview[];
}

export type EvalJobSseEvent =
  | {
      type: "snapshot";
      job_id: string;
      suite_id: string;
      name?: string;
      run_number?: number;
      status: string;
      runs_requested: number;
      case_ids_filter: string;
      triggered_by?: string;
      total_cases: number;
      total_iterations: number;
      completed_iterations: number;
      started_at: number | null;
      finished_at: number | null;
      summary: EvalSummaryStats;
      active_cases: EvalCaseProgress[];
      live_turns: EvalLiveTurnState[];
      case_results: EvalLiveCaseResultEntry[];
    }
  | { type: "log"; line: string }
  | ({ type: "case_progress" } & EvalCaseProgress)
  | {
      type: "turn_started";
      case_id: string;
      run_index: number;
      turn: number;
      total_turns: number;
      question: string;
      expected?: string;
      expected_answer?: string;
      expected_behavior?: string;
      attachments?: EvalAttachment[];
    }
  | {
      type: "turn_delta";
      case_id: string;
      run_index: number;
      turn: number;
      delta: string;
      offset: number;
    }
  | {
      type: "turn_tool_event";
      case_id: string;
      run_index: number;
      turn: number;
      event: import("@ag-workbench/types").ToolEvent;
    }
  | {
      type: "turn_sources";
      case_id: string;
      run_index: number;
      turn: number;
      sources: string[];
    }
  | {
      type: "turn_reset";
      case_id: string;
      run_index: number;
      turn: number;
    }
  | {
      type: "turn_completed";
      case_id: string;
      run_index: number;
      turn: number;
      text: string;
      sources: string[];
      tool_events: import("@ag-workbench/types").ToolEvent[];
      error?: string | null;
      eval_review?: EvalReview | null;
      reviewing?: boolean;
    }
  | {
      type: "turn_review_started";
      case_id: string;
      run_index: number;
      turn: number;
    }
  | {
      type: "turn_reviewed";
      case_id: string;
      run_index: number;
      turn: number;
      eval_review?: EvalReview | null;
    }
  | {
      type: "case_result";
      case_id: string;
      run_index: number;
      total_runs: number;
      completed_iterations: number;
      case_summary: EvalLiveCaseSummaryResult;
      iteration_review: EvalLiveIterationReview;
      summary: EvalSummaryStats;
    }
  | {
      type: "done";
      status: string;
      exit_code: number | null;
      suite_id: string;
      summary?: EvalSummaryStats;
    }
  | {
      type: "error";
      detail?: string;
      message?: string;
      line?: string;
    };

export interface AppSettings {
  eval_concurrency: number;
  theme: import("./theme").ThemePreference;
}
