// GitHub とのやりとり（REST の Git Data API。鍵は細かい権限のトークン）。
const API = 'https://api.github.com';

/** 読み込む表：GuildSim/data の .tsv と data/editor の中身、Unity の演出表。 */
export function wanted(path) {
  if (path.startsWith('GuildSim/data/') && path.endsWith('.tsv')) return true;
  if (path.startsWith('GuildSim/data/editor/')) return true;
  return path === 'GuildUnity/Assets/GuildScreen/Resources/stage.tsv';
}

export class GitHub {
  constructor({ token, owner, repo, branch }, fetchFn = globalThis.fetch.bind(globalThis)) {
    this.token = token; this.owner = owner; this.repo = repo; this.branch = branch || 'main';
    this.fetch = fetchFn;
  }
  async call(method, path, body) {
    const r = await this.fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.json()).message ?? ''; } catch { /* */ }
      const e = new Error(`GitHub ${r.status}：${msg}`);
      e.status = r.status;
      throw e;
    }
    return r.status === 204 ? null : r.json();
  }

  async head() {
    const ref = await this.call('GET', `/git/ref/heads/${encodeURIComponent(this.branch)}`);
    return ref.object.sha;
  }

  /** そのコミットの、読み込むファイルの一覧：[{ path, sha }]。want：読み込むパスか（既定は表のエディタの表）。 */
  async listFiles(commitSha, want = wanted) {
    const c = await this.call('GET', `/git/commits/${commitSha}`);
    const tree = await this.call('GET', `/git/trees/${c.tree.sha}?recursive=1`);
    if (tree.truncated) throw new Error('リポジトリのファイルが多すぎて一覧が切れた');
    return tree.tree.filter(e => e.type === 'blob' && want(e.path)).map(e => ({ path: e.path, sha: e.sha }));
  }

  async blobText(sha) {
    const b = await this.call('GET', `/git/blobs/${sha}`);
    const bin = atob(b.content.replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, ch => ch.charCodeAt(0));
    return new TextDecoder('utf-8').decode(bytes);
  }

  /**
   * ファイルを一つのコミットにして枝を進める（早送りだけ。枝が先に進んでいたら status 422 の誤り）。
   * files：{ パス: 中身 }（中身が null ならファイルを消す）。返り値：新しいコミットの sha。
   */
  async commit(parentSha, files, message) {
    const parent = await this.call('GET', `/git/commits/${parentSha}`);
    const tree = await this.call('POST', '/git/trees', {
      base_tree: parent.tree.sha,
      tree: Object.entries(files).map(([path, content]) => (content === null ? { path, mode: '100644', type: 'blob', sha: null } : { path, mode: '100644', type: 'blob', content })),
    });
    const c = await this.call('POST', '/git/commits', { message, tree: tree.sha, parents: [parentSha] });
    await this.call('PATCH', `/git/refs/heads/${encodeURIComponent(this.branch)}`, { sha: c.sha, force: false });
    return c.sha;
  }
}
