export function createGitHub(options?: { dir?: string; owner?: string; repo?: string }): {
  gitDir: string;
  init(): Promise<unknown>;
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>;
};
