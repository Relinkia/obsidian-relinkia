import type { NoteMapping } from './note-mapping';
import type { RelinkiaSettings } from './settings';
import type { PersistedSyncQueue } from './sync-service';

/**
 * Contenu de data.json tel que relu par `Plugin.loadData()` (TS-008 EPIC-OBS-006).
 * Réglages + clés écrites par les services via `serializedDataWrite`
 * (noteMapping, pendingQueue, graphSessions, …). Les clés inconnues sont conservées.
 */
export interface PersistedPluginData extends Partial<RelinkiaSettings> {
  noteMapping?: NoteMapping;
  pendingQueue?: PersistedSyncQueue;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Garde minimale de data.json : un objet (pas `null`, pas un tableau). */
export function isPersistedPluginData(value: unknown): value is PersistedPluginData {
  return isRecord(value);
}

/**
 * Frontière `loadData()` (`Promise<any>`) : retourne l'objet persisté, ou `null`
 * si data.json est absent ou ne contient pas un objet.
 */
export function toPersistedPluginData(raw: unknown): PersistedPluginData | null {
  return isPersistedPluginData(raw) ? raw : null;
}

/** Garde minimale du mapping persisté : un objet (les entrées ne sont pas filtrées). */
export function isNoteMapping(value: unknown): value is NoteMapping {
  return isRecord(value);
}

/** Garde minimale de la file de synchronisation persistée (CA4). */
export function isPersistedSyncQueue(value: unknown): value is PersistedSyncQueue {
  return isRecord(value) && Array.isArray(value.queue) && Array.isArray(value.deletedPaths);
}
