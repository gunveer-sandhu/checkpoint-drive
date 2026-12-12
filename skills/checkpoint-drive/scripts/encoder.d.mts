export function probeEncoder(): Promise<{
  source: "environment" | "automatic" | "none";
  status: "ready" | "missing" | "disabled" | "unavailable";
}>;
export function encodeLocal(texts: string[]): Promise<number[][] | undefined>;
export function encodeQuery(task: string): Promise<number[] | undefined>;
