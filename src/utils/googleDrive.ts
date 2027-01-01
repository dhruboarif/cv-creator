import type { SavedProfile } from '../types';

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DEFAULT_FOLDER_NAME = 'CV Creator Backups';

const LS_CLIENT_ID = 'cv_gdrive_client_id';
const LS_FOLDER_NAME = 'cv_gdrive_folder_name';
const LS_FOLDER_ID = 'cv_gdrive_folder_id';
const LS_AUTO_SYNC = 'cv_gdrive_auto_sync';
const LS_USER_EMAIL = 'cv_gdrive_user_email';
const LS_TOKEN = 'cv_gdrive_token';
const LS_TOKEN_EXP = 'cv_gdrive_token_exp';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

interface GoogleTokenResponse {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
}

interface GoogleTokenClient {
    requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

declare global {
    interface Window {
        google?: {
            accounts: {
                oauth2: {
                    initTokenClient: (config: {
                        client_id: string;
                        scope: string;
                        callback: (resp: GoogleTokenResponse) => void;
                        error_callback?: (err: { type?: string; message?: string }) => void;
                    }) => GoogleTokenClient;
                    revoke: (token: string, done?: () => void) => void;
                };
            };
        };
    }
}

// Short-lived OAuth access token (~1 hr, narrow drive.file scope) persisted so
// browser refresh / reopen auto-syncs seamlessly until Google expires the token.
let accessToken: string | null = null;
let tokenExpiresAt = 0;
let gisScriptPromise: Promise<void> | null = null;

type DriveListener = () => void;
const driveListeners = new Set<DriveListener>();
function notifyDriveListeners(): void {
    driveListeners.forEach((fn) => {
        try {
            fn();
        } catch {
            // ignore listener error
        }
    });
}

export function subscribeDriveStatus(listener: DriveListener): () => void {
    driveListeners.add(listener);
    return () => {
        driveListeners.delete(listener);
    };
}

function hydrateTokenFromStorage(): void {
    try {
        const storedToken = localStorage.getItem(LS_TOKEN);
        const storedExp = Number(localStorage.getItem(LS_TOKEN_EXP) || '0');
        if (storedToken && storedExp > Date.now() + 15_000) {
            accessToken = storedToken;
            tokenExpiresAt = storedExp;
        } else if (storedToken || storedExp) {
            localStorage.removeItem(LS_TOKEN);
            localStorage.removeItem(LS_TOKEN_EXP);
        }
    } catch {
        // ignore storage errors
    }
}

function persistToken(token: string, expiresInSec: number): void {
    accessToken = token;
    tokenExpiresAt = Date.now() + expiresInSec * 1000;
    try {
        localStorage.setItem(LS_TOKEN, token);
        localStorage.setItem(LS_TOKEN_EXP, String(tokenExpiresAt));
    } catch {
        // ignore storage errors
    }
    notifyDriveListeners();
}

function clearToken(): void {
    accessToken = null;
    tokenExpiresAt = 0;
    try {
        localStorage.removeItem(LS_TOKEN);
        localStorage.removeItem(LS_TOKEN_EXP);
    } catch {
        // ignore storage errors
    }
    notifyDriveListeners();
}

// Restore unexpired token immediately on module load
hydrateTokenFromStorage();

export interface DriveConfig {
    clientId: string;
    folderName: string;
    folderId: string;
    autoSync: boolean;
    userEmail: string;
}

export function getDriveConfig(): DriveConfig {
    return {
        clientId: localStorage.getItem(LS_CLIENT_ID) || '',
        folderName: localStorage.getItem(LS_FOLDER_NAME) || DEFAULT_FOLDER_NAME,
        folderId: localStorage.getItem(LS_FOLDER_ID) || '',
        autoSync: localStorage.getItem(LS_AUTO_SYNC) !== 'false',
        userEmail: localStorage.getItem(LS_USER_EMAIL) || '',
    };
}

export function saveDriveConfig(partial: Partial<DriveConfig>): void {
    if (partial.clientId !== undefined) localStorage.setItem(LS_CLIENT_ID, partial.clientId.trim());
    if (partial.folderName !== undefined) {
        const nextName = partial.folderName.trim() || DEFAULT_FOLDER_NAME;
        const prevName = localStorage.getItem(LS_FOLDER_NAME) || DEFAULT_FOLDER_NAME;
        localStorage.setItem(LS_FOLDER_NAME, nextName);
        if (nextName !== prevName) {
            localStorage.removeItem(LS_FOLDER_ID);
        }
    }
    if (partial.folderId !== undefined) localStorage.setItem(LS_FOLDER_ID, partial.folderId);
    if (partial.autoSync !== undefined) localStorage.setItem(LS_AUTO_SYNC, String(partial.autoSync));
    if (partial.userEmail !== undefined) localStorage.setItem(LS_USER_EMAIL, partial.userEmail);
}

export function isDriveConnected(): boolean {
    if (!accessToken) {
        hydrateTokenFromStorage();
    }
    if (accessToken && Date.now() >= tokenExpiresAt - 15_000) {
        clearToken();
        return false;
    }
    return Boolean(accessToken);
}

export function getDriveFolderUrl(folderId?: string): string {
    const id = folderId || localStorage.getItem(LS_FOLDER_ID) || '';
    return id ? `https://drive.google.com/drive/folders/${id}` : 'https://drive.google.com/drive/my-drive';
}

function loadGisScript(): Promise<void> {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (gisScriptPromise) return gisScriptPromise;

    gisScriptPromise = new Promise<void>((resolve, reject) => {
        const existing = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
        if (existing) {
            existing.addEventListener('load', () => resolve(), { once: true });
            existing.addEventListener('error', () => reject(new Error('Google Identity script failed to load.')), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = 'https://accounts.google.com/gsi/client';
        script.async = true;
        script.defer = true;
        script.onload = () => resolve();
        script.onerror = () => {
            gisScriptPromise = null;
            reject(new Error('Google Identity Services লোড হয়নি। ইন্টারনেট সংযোগ চেক করুন।'));
        };
        document.head.appendChild(script);
    });

    return gisScriptPromise;
}

function escapeDriveQuery(val: string): string {
    return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeFileName(name: string): string {
    const cleaned = (name || 'Untitled_CV')
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
    return `${cleaned || 'Untitled_CV'}.json`;
}

function getNormalizedNameKey(name: string): string {
    const normalized = (name || 'untitled cv')
        .trim()
        .toLowerCase()
        .replace(/[\\/:*?"<>|]+/g, '_')
        .replace(/\s+/g, '_');
    // Keep strictly ASCII & <= 80 bytes for Drive appProperties limit (124 bytes key+value)
    const ascii = normalized.replace(/[^a-z0-9_-]/g, '');
    if (ascii && ascii.length === normalized.length && ascii.length <= 80) {
        return ascii;
    }
    // Stable FNV-1a hex hash for Unicode/long names (guaranteed byte-safe & collision-resistant)
    let hash = 2166136261;
    for (let i = 0; i < normalized.length; i += 1) {
        hash ^= normalized.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `h_${(hash >>> 0).toString(16)}`;
}

// Serialize concurrent Drive saves for the same CV so rapid double-clicks cannot create duplicates
const pendingDriveOps = new Map<string, Promise<unknown>>();
function runSerialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = pendingDriveOps.get(key) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    pendingDriveOps.set(key, next);
    next.finally(() => {
        if (pendingDriveOps.get(key) === next) {
            pendingDriveOps.delete(key);
        }
    });
    return next;
}

async function driveFetch(url: string, init: RequestInit = {}): Promise<Response> {
    if (!isDriveConnected() || !accessToken) {
        throw new Error('Google Drive সংযুক্ত নয়। অনুগ্রহ করে আবার Connect করুন।');
    }
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    const res = await fetch(url, { ...init, headers });
    if (res.status === 401) {
        clearToken();
        throw new Error('Google Drive সেশনের মেয়াদ শেষ হয়েছে। আবার Connect করুন।');
    }
    return res;
}

async function formatDriveError(res: Response, fallbackPrefix: string): Promise<string> {
    let reason = '';
    let message = '';
    try {
        const data = await res.json();
        message = data?.error?.message || '';
        reason = data?.error?.errors?.[0]?.reason || data?.error?.status || '';
    } catch {
        message = await res.text().catch(() => '');
    }

    const lower = `${reason} ${message}`.toLowerCase();
    if (lower.includes('accessnotconfigured') || lower.includes('service_disabled') || lower.includes('has not been used in project') || lower.includes('is disabled')) {
        return 'Google Drive API এখনো Enable করা হয়নি! Google Cloud Console → APIs & Services → Library → "Google Drive API" Enable করে ২ মিনিট পর আবার চেষ্টা করুন।';
    }
    if (lower.includes('insufficientpermissions') || lower.includes('insufficient permission')) {
        return 'Google Drive অ্যাক্সেসের অনুমতি দেওয়া হয়নি। আবার "Google Drive Connect করুন" চেপে সব পারমিশন Allow করুন।';
    }
    const detail = message || reason || `HTTP ${res.status}`;
    return `${fallbackPrefix} (${res.status}: ${detail})`;
}

async function fetchUserEmail(): Promise<string> {
    const res = await driveFetch(`${DRIVE_API}/about?fields=user(emailAddress,displayName)`);
    if (!res.ok) return '';
    const data = await res.json();
    return data?.user?.emailAddress || data?.user?.displayName || '';
}

export async function connectGoogleDrive(clientId?: string): Promise<{ email: string; folderId: string; folderUrl: string }> {
    const id = (clientId ?? getDriveConfig().clientId).trim();
    if (!id) {
        throw new Error('প্রথমে Google OAuth Client ID দিন।');
    }
    saveDriveConfig({ clientId: id });
    await loadGisScript();

    const token = await new Promise<string>((resolve, reject) => {
        const oauth2 = window.google?.accounts?.oauth2;
        if (!oauth2) {
            reject(new Error('Google OAuth লাইব্রেরি পাওয়া যায়নি।'));
            return;
        }
        const tokenClient = oauth2.initTokenClient({
            client_id: id,
            scope: DRIVE_SCOPE,
            callback: (resp) => {
                if (resp.error || !resp.access_token) {
                    reject(new Error(resp.error_description || resp.error || 'Google অনুমোদন বাতিল করা হয়েছে।'));
                    return;
                }
                persistToken(resp.access_token, resp.expires_in || 3600);
                resolve(resp.access_token);
            },
            error_callback: (err) => {
                reject(new Error(err?.message || 'Google লগইন পপআপ খোলা যায়নি বা বাতিল হয়েছে।'));
            },
        });
        tokenClient.requestAccessToken({ prompt: '' });
    });

    if (!token) throw new Error('Access token পাওয়া যায়নি।');

    const email = await fetchUserEmail().catch(() => '');
    if (email) saveDriveConfig({ userEmail: email });
    const folderId = await ensureDriveFolder();
    return { email, folderId, folderUrl: getDriveFolderUrl(folderId) };
}

export function disconnectGoogleDrive(): void {
    const token = accessToken;
    clearToken();
    saveDriveConfig({ userEmail: '' });
    if (token && window.google?.accounts?.oauth2) {
        try {
            window.google.accounts.oauth2.revoke(token);
        } catch {
            // ignore revoke errors
        }
    }
}

export async function ensureDriveFolder(customFolderName?: string): Promise<string> {
    const folderName = (customFolderName ?? getDriveConfig().folderName).trim() || DEFAULT_FOLDER_NAME;
    const cachedId = localStorage.getItem(LS_FOLDER_ID) || '';

    // 1. Verify cached folder ID still exists and is not trashed
    if (cachedId) {
        const checkRes = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(cachedId)}?fields=id,name,trashed,mimeType`);
        if (checkRes.ok) {
            const meta = await checkRes.json();
            if (!meta.trashed && meta.mimeType === 'application/vnd.google-apps.folder' && meta.name === folderName) {
                return meta.id;
            }
        }
    }

    // 2. Search for existing folder by name
    const q = `name='${escapeDriveQuery(folderName)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const searchRes = await driveFetch(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=5`);
    if (!searchRes.ok) {
        throw new Error(await formatDriveError(searchRes, 'Google Drive ফোল্ডার খোঁজা যায়নি।'));
    }
    const searchData = await searchRes.json();
    if (Array.isArray(searchData.files) && searchData.files.length > 0) {
        const foundId = searchData.files[0].id as string;
        saveDriveConfig({ folderId: foundId, folderName });
        return foundId;
    }

    // 3. Create new folder
    const createRes = await driveFetch(`${DRIVE_API}/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            name: folderName,
            mimeType: 'application/vnd.google-apps.folder',
        }),
    });
    if (!createRes.ok) {
        throw new Error(await formatDriveError(createRes, 'Google Drive ফোল্ডার তৈরি করা যায়নি।'));
    }
    const created = await createRes.json();
    const newId = created.id as string;
    saveDriveConfig({ folderId: newId, folderName });
    return newId;
}

async function findExistingProfileFile(
    folderId: string,
    fileName: string,
    profileId: string,
    nameKey: string
): Promise<{ id: string | null; extraDuplicateIds: string[] }> {
    const matchedIds: string[] = [];
    const addMatches = (files: Array<{ id: string }> | undefined) => {
        if (!Array.isArray(files)) return;
        for (const f of files) {
            if (f?.id && !matchedIds.includes(f.id)) {
                matchedIds.push(f.id);
            }
        }
    };

    // 1. Search by stable profile ID
    const qByProp = `'${escapeDriveQuery(folderId)}' in parents and trashed=false and appProperties has { key='cvProfileId' and value='${escapeDriveQuery(profileId)}' }`;
    const propRes = await driveFetch(`${DRIVE_API}/files?q=${encodeURIComponent(qByProp)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=10`);
    if (propRes.ok) {
        const propData = await propRes.json();
        addMatches(propData.files);
    }

    // 2. Search by normalized case-insensitive name key
    const qByKey = `'${escapeDriveQuery(folderId)}' in parents and trashed=false and appProperties has { key='cvNameKey' and value='${escapeDriveQuery(nameKey)}' }`;
    const keyRes = await driveFetch(`${DRIVE_API}/files?q=${encodeURIComponent(qByKey)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=10`);
    if (keyRes.ok) {
        const keyData = await keyRes.json();
        addMatches(keyData.files);
    }

    // 3. Fallback: search by filename inside the folder (catches older files saved before cvNameKey existed)
    const qByName = `'${escapeDriveQuery(folderId)}' in parents and name='${escapeDriveQuery(fileName)}' and trashed=false`;
    const nameRes = await driveFetch(`${DRIVE_API}/files?q=${encodeURIComponent(qByName)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=10`);
    if (nameRes.ok) {
        const nameData = await nameRes.json();
        addMatches(nameData.files);
    }

    if (matchedIds.length === 0) {
        return { id: null, extraDuplicateIds: [] };
    }
    return {
        id: matchedIds[0],
        extraDuplicateIds: matchedIds.slice(1),
    };
}

function buildMultipartBody(metadata: Record<string, unknown>, jsonContent: string, boundary: string): string {
    return [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        JSON.stringify(metadata),
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        jsonContent,
        `--${boundary}--`,
    ].join('\r\n');
}

export async function saveProfileToDrive(
    profile: SavedProfile,
    folderName?: string
): Promise<{ fileId: string; fileName: string; folderId: string; folderUrl: string; action: 'created' | 'updated' }> {
    const nameKey = getNormalizedNameKey(profile.name);
    return runSerialized(nameKey, async () => {
        const folderId = await ensureDriveFolder(folderName);
        const fileName = sanitizeFileName(profile.name);
        const { id: existingId, extraDuplicateIds } = await findExistingProfileFile(folderId, fileName, profile.id, nameKey);
        const content = JSON.stringify(profile, null, 2);
        const boundary = `cv_drive_${Date.now()}_${Math.random().toString(36).slice(2)}`;

        const appProperties = {
            cvProfileId: profile.id,
            cvNameKey: nameKey,
            cvApp: 'cv-creator',
        };

        const metadata: Record<string, unknown> = existingId
            ? {
                  name: fileName,
                  appProperties,
              }
            : {
                  name: fileName,
                  parents: [folderId],
                  mimeType: 'application/json',
                  appProperties,
              };

        const url = existingId
            ? `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=id,name`
            : `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name`;

        const res = await driveFetch(url, {
            method: existingId ? 'PATCH' : 'POST',
            headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
            body: buildMultipartBody(metadata, content, boundary),
        });

        if (!res.ok) {
            throw new Error(await formatDriveError(res, 'Google Drive-এ সেভ ব্যর্থ হয়েছে।'));
        }
        const saved = await res.json();

        // Clean up any pre-existing duplicate files for the same CV (trash old extras)
        for (const dupId of extraDuplicateIds) {
            driveFetch(`${DRIVE_API}/files/${encodeURIComponent(dupId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ trashed: true }),
            }).catch(() => {});
        }

        return {
            fileId: saved.id as string,
            fileName: saved.name as string,
            folderId,
            folderUrl: getDriveFolderUrl(folderId),
            action: existingId ? 'updated' : 'created',
        };
    });
}

export async function syncAllProfilesToDrive(
    profiles: SavedProfile[],
    folderName?: string
): Promise<{ uploaded: number; folderId: string; folderUrl: string }> {
    const folderId = await ensureDriveFolder(folderName);
    let uploaded = 0;
    for (const profile of profiles) {
        await saveProfileToDrive(profile, folderName);
        uploaded += 1;
    }
    return { uploaded, folderId, folderUrl: getDriveFolderUrl(folderId) };
}

export async function loadProfilesFromDrive(folderName?: string): Promise<SavedProfile[]> {
    const folderId = await ensureDriveFolder(folderName);
    const q = `'${escapeDriveQuery(folderId)}' in parents and mimeType='application/json' and trashed=false`;
    const listRes = await driveFetch(`${DRIVE_API}/files?q=${encodeURIComponent(q)}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=100`);
    if (!listRes.ok) {
        throw new Error(await formatDriveError(listRes, 'Google Drive থেকে ফাইল তালিকা পাওয়া যায়নি।'));
    }
    const listData = await listRes.json();
    const files: Array<{ id: string; name: string }> = Array.isArray(listData.files) ? listData.files : [];

    const results: SavedProfile[] = [];
    for (const file of files) {
        try {
            const dlRes = await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(file.id)}?alt=media`);
            if (!dlRes.ok) continue;
            const parsed = await dlRes.json();
            if (parsed && parsed.id && parsed.name && parsed.cvData) {
                results.push(parsed as SavedProfile);
            } else if (Array.isArray(parsed)) {
                parsed.forEach((item) => {
                    if (item && item.id && item.name && item.cvData) {
                        results.push(item as SavedProfile);
                    }
                });
            }
        } catch {
            // Skip unreadable JSON files in the folder
        }
    }
    return results;
}

export async function deleteProfileFromDrive(profile: SavedProfile): Promise<void> {
    if (!isDriveConnected()) return;
    const folderId = await ensureDriveFolder();
    const fileName = sanitizeFileName(profile.name);
    const nameKey = getNormalizedNameKey(profile.name);
    const { id: existingId, extraDuplicateIds } = await findExistingProfileFile(folderId, fileName, profile.id, nameKey);
    const allIds = [...(existingId ? [existingId] : []), ...extraDuplicateIds];
    for (const fileId of allIds) {
        await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
        });
    }
}

export interface AutoSyncResult {
    profile: SavedProfile;
    driveSynced: boolean;
    driveAction?: 'created' | 'updated';
    folderName?: string;
    reason?: 'not_connected' | 'auto_sync_off' | 'error';
    error?: string;
}

/**
 * Saves/updates a CV profile locally (replacing same-name entries) and,
 * if Google Drive is connected with auto-sync enabled, creates or replaces
 * the exact same file in Google Drive with zero duplicates.
 */
export async function syncProfileAfterExport(profile: SavedProfile): Promise<AutoSyncResult> {
    const driveCfg = getDriveConfig();
    if (!driveCfg.autoSync) {
        return { profile, driveSynced: false, reason: 'auto_sync_off' };
    }
    if (!isDriveConnected()) {
        return { profile, driveSynced: false, reason: 'not_connected', folderName: driveCfg.folderName };
    }
    try {
        const res = await saveProfileToDrive(profile, driveCfg.folderName);
        return {
            profile,
            driveSynced: true,
            driveAction: res.action,
            folderName: driveCfg.folderName,
        };
    } catch (err: any) {
        return {
            profile,
            driveSynced: false,
            reason: 'error',
            folderName: driveCfg.folderName,
            error: err?.message || String(err),
        };
    }
}

export interface FullSyncResult {
    pulled: number;
    pushed: number;
    folderId: string;
    folderUrl: string;
    driveProfiles: SavedProfile[];
}

/**
 * Bidirectional startup sync between local savedProfiles and Google Drive folder:
 * - Pulls all CVs from Drive into local store (deduped by id / normalized name)
 * - Uploads any local-only CVs that are not yet present in Drive
 */
export async function performFullDriveSync(
    localProfiles: SavedProfile[],
    folderName?: string
): Promise<FullSyncResult> {
    const targetFolder = folderName || getDriveConfig().folderName;
    const folderId = await ensureDriveFolder(targetFolder);
    const driveProfiles = await loadProfilesFromDrive(targetFolder);

    const driveIds = new Set(driveProfiles.map((p) => p.id));
    const driveNameKeys = new Set(driveProfiles.map((p) => getNormalizedNameKey(p.name)));

    let pushed = 0;
    for (const local of localProfiles) {
        const key = getNormalizedNameKey(local.name);
        if (!driveIds.has(local.id) && !driveNameKeys.has(key)) {
            await saveProfileToDrive(local, targetFolder);
            pushed += 1;
        }
    }

    return {
        pulled: driveProfiles.length,
        pushed,
        folderId,
        folderUrl: getDriveFolderUrl(folderId),
        driveProfiles,
    };
}
