import type {FirestoreEvent} from "firebase-functions/v2/firestore";
import {GoogleAuth, type IdTokenClient} from "google-auth-library";

type RouteBoardKind = "routes" | "services" | "routeChangeNotifications";
type SourceEvent = Pick<FirestoreEvent<unknown, {documentId: string}>, "id" | "params" | "project" | "time">;
type RouteBoardInvalidation = {
  eventId: string;
  kind: RouteBoardKind;
  documentId: string;
  occurredAt: string;
  sourceProject: string;
};

const auth = new GoogleAuth();
const tokenClients = new Map<string, Promise<IdTokenClient>>();
const rfc3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

function requireSourceProject() {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
  if (!project || project !== process.env.ROTA_EARNINGS_SOURCE_PROJECT) {
    throw new Error("Route board source project mismatch");
  }
  if (!process.env.ROTA_EARNINGS_BRIDGE_EMAIL?.trim()) {
    throw new Error("Route board bridge identity unavailable");
  }
  return project;
}

function boardAudience() {
  const configured = process.env.ROTA_EARNINGS_EVENTS_URL ?? "";
  try {
    // Check the raw URL because URL parsing normalizes alternate paths and empty credentials.
    if (/^https:\/\/[^/?#@\\\s]+\/api\/internal\/earnings\/events$/.test(configured)) {
      const endpoint = new URL(configured);
      endpoint.pathname = "/api/internal/rota-board/events";
      return endpoint.href;
    }
  } catch { /* Keep the configured URL out of errors. */ }
  throw new Error("Route board endpoint unavailable");
}

function tokenClient(audience: string) {
  const cached = tokenClients.get(audience);
  if (cached) return cached;
  const client = auth.getIdTokenClient(audience).catch((error) => {
    tokenClients.delete(audience);
    throw error;
  });
  tokenClients.set(audience, client);
  return client;
}

async function requestBoard(method: "POST" | "PUT", invalidation?: RouteBoardInvalidation) {
  const audience = boardAudience();
  const isCapture = method === "POST";
  try {
    const client = await tokenClient(audience);
    await client.request({
      url: audience,
      method,
      data: invalidation,
      timeout: isCapture ? 10000 : 45000,
      maxRedirects: 0,
      retry: false,
      responseType: "text",
      validateStatus: (status) => isCapture ? status === 202 : status >= 200 && status < 300,
    });
  } catch {
    throw new Error(isCapture ? "Route board destination ACK unavailable" : "Route board worker unavailable");
  }
}

export async function captureRouteBoardChange(kind: RouteBoardKind, event: SourceEvent) {
  if (process.env.ROTA_BOARD_BRIDGE_ENABLED !== "true") return;
  const sourceProject = requireSourceProject();
  if (event.project !== sourceProject) throw new Error("Route board event project mismatch");

  const {id: eventId, time: occurredAt} = event;
  const documentId = event.params?.documentId;
  if (typeof eventId !== "string" || !eventId || typeof documentId !== "string" || !documentId ||
    typeof occurredAt !== "string" || !rfc3339.test(occurredAt) || !Number.isFinite(Date.parse(occurredAt))) {
    throw new Error("Route board event metadata invalid");
  }

  await requestBoard("POST", {eventId, kind, documentId, occurredAt, sourceProject});
}

export async function retryRouteBoardMirror() {
  if (process.env.ROTA_BOARD_BRIDGE_ENABLED !== "true") return;
  requireSourceProject();
  await requestBoard("PUT");
}
