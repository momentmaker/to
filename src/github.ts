/** Null when there is no such file. Empty for a file that is not text, such as a picture. */
export type Read = (path: string) => Promise<string | null>;

export interface Commit {
  message: string;
  write?: Record<string, string>;
  /** Files that are already in base64. */
  pictures?: Record<string, string>;
  remove?: string[];
}

export interface Edit<T> {
  commit?: Commit;
  result: T;
}

const ATTEMPTS = 3;

async function graphql<T>(env: Env, query: string, variables: object): Promise<T> {
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "content-type": "application/json",
      "user-agent": "to",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const { data, errors } = await response.json<{ data: T; errors?: { message: string }[] }>();
  if (errors?.length) throw new Error(`GitHub: ${errors[0]?.message}`);
  return data;
}

function repository(env: Env): { owner: string; name: string } {
  const [owner = "", name = ""] = env.GITHUB_REPO.split("/");
  return { owner, name };
}

async function branchHead(env: Env): Promise<string> {
  const data = await graphql<{ repository: { ref: { target: { oid: string } } | null } }>(
    env,
    `query ($owner: String!, $name: String!, $ref: String!) {
      repository(owner: $owner, name: $name) { ref(qualifiedName: $ref) { target { oid } } }
    }`,
    { ...repository(env), ref: `refs/heads/${env.GITHUB_BRANCH}` },
  );
  if (!data.repository.ref) throw new Error(`branch ${env.GITHUB_BRANCH} not found`);
  return data.repository.ref.target.oid;
}

export async function isPrivate(env: Env): Promise<boolean> {
  const data = await graphql<{ repository: { isPrivate: boolean } }>(
    env,
    `query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { isPrivate } }`,
    repository(env),
  );
  return data.repository.isPrivate;
}

function readerAt(env: Env, head: string): Read {
  return async (path) => {
    const data = await graphql<{ repository: { object: { text: string | null; isTruncated: boolean } | null } }>(
      env,
      `query ($owner: String!, $name: String!, $expression: String!) {
        repository(owner: $owner, name: $name) { object(expression: $expression) { ... on Blob { text isTruncated } } }
      }`,
      { ...repository(env), expression: `${head}:${path}` },
    );
    const file = data.repository.object;
    if (file?.text && file.isTruncated) throw new Error(`${path} is too large to read whole`);
    return file && (file.text ?? "");
  };
}

function base64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

async function push(env: Env, head: string, { message, write = {}, pictures = {}, remove = [] }: Commit): Promise<void> {
  await graphql(
    env,
    `mutation ($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }`,
    {
      input: {
        branch: { repositoryNameWithOwner: env.GITHUB_REPO, branchName: env.GITHUB_BRANCH },
        expectedHeadOid: head,
        message: { headline: message },
        fileChanges: {
          additions: [
            ...Object.entries(write).map(([path, text]) => ({ path, contents: base64(text) })),
            ...Object.entries(pictures).map(([path, contents]) => ({ path, contents })),
          ],
          deletions: remove.map((path) => ({ path })),
        },
      },
    },
  );
}

export async function openRepo(env: Env): Promise<Read> {
  return readerAt(env, await branchHead(env));
}

export async function edit<T>(env: Env, change: (read: Read) => Promise<Edit<T>>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const head = await branchHead(env);
    const { commit, result } = await change(readerAt(env, head));
    if (!commit) return result;
    try {
      await push(env, head, commit);
      return result;
    } catch (error) {
      const branchMoved = (await branchHead(env)) !== head;
      if (!branchMoved || attempt === ATTEMPTS) throw error;
    }
  }
}
