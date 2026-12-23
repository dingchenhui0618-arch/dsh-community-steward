import { spawnSync } from 'node:child_process';

/** Run the GitHub CLI synchronously and return stdout. */
export function gh(args, { timeout = 120000 } = {}) {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const err = String(r.stderr || r.stdout || '').trim().slice(0, 700);
    throw new Error(`gh ${args.slice(0, 3).join(' ')} failed (exit ${r.status}): ${err}`);
  }
  return r.stdout || '';
}

export function ghJson(args, opts) {
  const t = gh(args, opts).trim();
  return t ? JSON.parse(t) : null;
}

export function getNotifications() {
  return ghJson(['api', '/notifications?all=true&per_page=100']);
}

export function getOwnOpen(owner, limit = 60) {
  return ghJson([
    'search', 'issues', '--owner', owner, '--state', 'open', '--include-prs',
    '--limit', String(limit),
    '--json', 'id,isPullRequest,labels,number,repository,state,title,updatedAt,url,commentsCount'
  ]);
}

export function getMentions(owner, limit = 30) {
  return ghJson([
    'search', 'issues', '--involves', owner, '--state', 'open',
    '--limit', String(limit),
    '--json', 'number,title,repository,isPullRequest,updatedAt,url,commentsCount'
  ]);
}

export function searchRepositories(query, limit = 25) {
  return ghJson(['search', 'repos', query, '--limit', String(limit), '--json', 'fullName,stargazersCount,updatedAt,description']);
}

export function getRepo(repo) {
  return ghJson(['api', `repos/${repo}`]);
}

export function getRepoIssues(repo, perPage = 4) {
  return ghJson(['api', `repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=${perPage}`]);
}

export function notificationHtmlUrl(n) {
  const repo = n?.repository?.full_name || '';
  const type = n?.subject?.type || '';
  const api = n?.subject?.url || '';
  if (type === 'CheckSuite' || type === 'CheckRun') return `https://github.com/${repo}/actions`;
  if (api.startsWith('https://api.github.com/repos/')) return api.replace('https://api.github.com/repos/', 'https://github.com/');
  if (n?.subject?.latest_comment_url?.startsWith('https://api.github.com/repos/')) {
    return String(n.repository?.html_url || `https://github.com/${repo}`);
  }
  return n?.repository?.html_url || `https://github.com/${repo}`;
}
