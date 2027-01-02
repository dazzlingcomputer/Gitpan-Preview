declare const worker: {
  fetch(
    request: Request,
    env: Record<string, string | undefined>,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ): Promise<Response>;
};
export default worker;
