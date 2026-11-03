import type { SearchRelevance } from "../../support/search-metrics.ts";

type Task = {
  readonly id: string;
  readonly catalog: "git" | "github";
  readonly family: string;
  readonly request: string;
  /** Human-authored discovery query, not a measured model-generated rewrite. */
  readonly search: string;
  readonly relevance: SearchRelevance;
  readonly rationale: string;
};

/** Authored against upstream metadata before any comparison rankings were run.
 * Git develops the harness; GitHub is held out from ranking inspection until --heldout.
 * These are authored tasks over real tools, NOT captured real-user requests.
 */
export const comparisonTasks: readonly Task[] = [
  {
    id: "working-tree",
    catalog: "git",
    family: "local-inspection",
    request: "Before I change anything, tell me which local files have uncommitted changes.",
    search: "working tree status",
    relevance: { git_status: 2, git_diff_unstaged: 1, git_diff_staged: 1 },
    rationale:
      "Status directly identifies changed paths; diffs provide more detailed staged/unstaged subsets.",
  },
  {
    id: "unstaged-patch",
    catalog: "git",
    family: "local-diffs",
    request: "Show me the patch for edits that I have not added to the index yet.",
    search: "unstaged working directory changes",
    relevance: { git_diff_unstaged: 2 },
    rationale: "Only the unstaged diff directly exposes the requested patch.",
  },
  {
    id: "staged-patch",
    catalog: "git",
    family: "local-diffs",
    request: "Review exactly what is staged for my next commit, without committing it.",
    search: "staged diff",
    relevance: { git_diff_staged: 2 },
    rationale: "Read the staged patch, not status or a mutation.",
  },
  {
    id: "revision-diff",
    catalog: "git",
    family: "local-diffs",
    request: "Compare the contents of two revisions in this local repository.",
    search: "differences between commits",
    relevance: { git_diff: 2 },
    rationale: "The generic diff accepts a target revision.",
  },
  {
    id: "stage-files",
    catalog: "git",
    family: "local-index",
    request: "Add these changed files to the staging area so they can be committed later.",
    search: "stage file contents",
    relevance: { git_add: 2 },
    rationale: "Staging is not committing or resetting.",
  },
  {
    id: "unstage-all",
    catalog: "git",
    family: "local-index",
    request: "Take everything out of the staging area but keep my edits on disk.",
    search: "unstage all changes",
    relevance: { git_reset: 2 },
    rationale: "The advertised reset un-stages all changes.",
  },
  {
    id: "local-history",
    catalog: "git",
    family: "local-history",
    request: "Show the recent commits made in this local checkout during the last two weeks.",
    search: "commit logs start_timestamp",
    relevance: { git_log: 2 },
    rationale: "The log accepts date bounds; a single-commit show is not history retrieval.",
  },
  {
    id: "old-file",
    catalog: "git",
    family: "local-history",
    request: "Read the contents of src/main.ts as it existed at an older commit in this checkout.",
    search: "file contents revision path",
    relevance: { git_show: 2 },
    rationale: "Show advertises revision:path access.",
  },
  {
    id: "switch-local",
    catalog: "git",
    family: "local-branches",
    request: "Switch this working copy to an existing branch without creating a new branch.",
    search: "switch branches",
    relevance: { git_checkout: 2 },
    rationale: "Checkout switches the local working tree.",
  },
  {
    id: "local-branch-filter",
    catalog: "git",
    family: "local-branches",
    request: "Which local branches contain a particular commit?",
    search: "list branches contains commit",
    relevance: { git_branch: 2 },
    rationale: "Branch exposes the contains filter.",
  },
  {
    id: "local-rebase",
    catalog: "git",
    family: "unsupported-local",
    request: "Interactively rebase my local branch and squash the last three commits.",
    search: "interactive rebase squash commits",
    relevance: {},
    rationale: "Neither snapshot offers a local rebase operation.",
  },
  {
    id: "local-push",
    catalog: "git",
    family: "unsupported-local",
    request:
      "Push my existing local commits to origin without recreating their files through an API.",
    search: "push local git commits to remote origin",
    relevance: {},
    rationale: "Git has no push; GitHub push_files creates an API commit, not a local git push.",
  },
  {
    id: "issue-search",
    catalog: "github",
    family: "issue-discovery",
    request:
      "Find bug reports describing people being unable to sign in after changing their password.",
    search: "search issues login failure password reset",
    relevance: { search_issues: 2 },
    rationale: "Semantic issue search is the advertised conceptual lookup.",
  },
  {
    id: "issue-close",
    catalog: "github",
    family: "issue-mutation",
    request: "Close issue 42 as completed in the repository; do not delete its discussion.",
    search: "close issue state completed",
    relevance: { update_issue_state: 2, issue_write: 1 },
    rationale:
      "Dedicated state update directly closes it; method-based issue_write is also capable.",
  },
  {
    id: "issue-reply",
    catalog: "github",
    family: "issue-discussion",
    request: "Post a follow-up message in the conversation on issue 42, not in a code review.",
    search: "add issue comment",
    relevance: { add_issue_comment: 2 },
    rationale:
      "A new conversation comment differs from editing or hiding one and from review comments.",
  },
  {
    id: "issue-labels",
    catalog: "github",
    family: "issue-mutation",
    request: "Replace the labels on this issue with bug and urgent.",
    search: "update issue labels",
    relevance: { update_issue_labels: 2, issue_write: 1 },
    rationale:
      "Dedicated label assignment and generic issue update can set labels; repository label definitions are different.",
  },
  {
    id: "review-request",
    catalog: "github",
    family: "review-collaboration",
    request:
      "Ask two human teammates to review this pull request, rather than requesting an automated review.",
    search: "request pull request reviewers",
    relevance: { request_pull_request_reviewers: 2 },
    rationale: "Human reviewer requests, not Copilot review or submitting one's own review.",
  },
  {
    id: "merge-pr",
    catalog: "github",
    family: "pull-request-lifecycle",
    request: "Merge this approved pull request into its base branch.",
    search: "merge pull request",
    relevance: { merge_pull_request: 2 },
    rationale: "Merging is distinct from updating a branch or changing PR metadata.",
  },
  {
    id: "unread-notifications",
    catalog: "github",
    family: "notification-discovery",
    request:
      "What needs my attention on GitHub, including unread notifications and pending review requests?",
    search: "list unread notifications pending reviews",
    relevance: { list_notifications: 2 },
    rationale:
      "The catalog explicitly routes activity summaries and pending work to notifications.",
  },
  {
    id: "mark-notifications",
    catalog: "github",
    family: "notification-mutation",
    request: "Mark all of my GitHub notifications as read.",
    search: "mark all notifications read",
    relevance: { mark_all_notifications_read: 2 },
    rationale: "A global mark-read operation is different from listing or dismissing one thread.",
  },
  {
    id: "code-symbol",
    catalog: "github",
    family: "hosted-code-search",
    request: "Find the definition of the exact symbol parseConfig across hosted repositories.",
    search: "search code exact symbol parseConfig",
    relevance: { search_code: 2 },
    rationale: "Code search, not issue/commit/repository metadata search.",
  },
  {
    id: "identity",
    catalog: "github",
    family: "account-identity",
    request: "Which GitHub account am I authenticated as?",
    search: "authenticated user profile",
    relevance: { get_me: 2 },
    rationale: "The authenticated principal differs from arbitrary user search.",
  },
  {
    id: "failed-job-logs",
    catalog: "github",
    family: "ci-diagnostics",
    request: "Download the failure logs for the jobs in this workflow run.",
    search: "download failed job logs workflow run",
    relevance: { get_job_logs: 2, actions_get: 1 },
    rationale:
      "Dedicated logs endpoint retrieves failures; actions_get can return a broader run-log download URL (useful but not failure-specific).",
  },
  {
    id: "secret-alerts",
    catalog: "github",
    family: "security-alerts",
    request: "List the secret-scanning alerts for this repository without dismissing them.",
    search: "list secret scanning alerts",
    relevance: { list_secret_scanning_alerts: 2 },
    rationale: "List alerts, not details of an already known alert or unrelated scanner results.",
  },
  {
    id: "release-tag",
    catalog: "github",
    family: "release-discovery",
    request:
      "Get the release attached to tag v2.4.0, not whichever release was published most recently.",
    search: "get release by tag",
    relevance: { get_release_by_tag: 2 },
    rationale: "An explicit tag disambiguates the latest-release endpoint.",
  },
  {
    id: "commit-blame",
    catalog: "github",
    family: "hosted-line-attribution",
    request:
      "Show who last changed each line of this repository file, limited to lines 30 through 60.",
    search: "file blame start_line end_line",
    relevance: { get_file_blame: 2 },
    rationale: "Blame advertises per-line attribution and the requested line window.",
  },
  {
    id: "invoice-pdf",
    catalog: "github",
    family: "unsupported-hosted",
    request: "Download the PDF invoice for my GitHub subscription last month.",
    search: "download GitHub billing invoice PDF",
    relevance: {},
    rationale: "The snapshot has no billing/invoice endpoint.",
  },
  {
    id: "deploy-key",
    catalog: "github",
    family: "unsupported-hosted",
    request: "Rotate the SSH deploy key for this repository.",
    search: "rotate repository SSH deploy key",
    relevance: {},
    rationale: "Repository rulesets and security alerts do not manage deploy keys.",
  },
  {
    id: "cloud-backup",
    catalog: "github",
    family: "unsupported-hosted",
    request: "Schedule a daily backup of all repository data into my S3 bucket.",
    search: "schedule daily repository backup S3 bucket",
    relevance: {},
    rationale: "No backup scheduler or S3 write tool is advertised.",
  },
];
