import { Platform } from 'react-native';
import { File } from 'expo-file-system';

// 폰에서 테스트할 때는 서버를 돌리는 컴퓨터의 IP로 (예: http://192.168.0.10:8080). localhost는 폰 자신을 가리킨다.
const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8080';
// shortcut: 로그인이 없어 대원 ID를 환경변수로 고정, 로그인 화면이 생기면 그 값으로
const PARAMEDIC_ID = process.env.EXPO_PUBLIC_PARAMEDIC_ID ?? '1';

export type ServerCallStatus =
  | 'QUEUED' | 'DIALING' | 'ACCEPTED' | 'REJECTED' | 'DOCTOR_CHECKING'
  | 'CONFIRMING' | 'NO_ANSWER' | 'CANCELLED' | 'SELECTED';

export interface ServerCall {
  id: number;
  hospitalName: string;
  status: ServerCallStatus;
  distanceKm: number | null;
  etaMin: number | null;
  acceptor: string | null; // 수락한 사람이 말한 성함·직책 (음성 인식 그대로)
}

export interface VoiceResult {
  ktasLevel: number | null; // 대원이 "KTAS 2"처럼 말했을 때만 값. AI는 KTAS를 매기지 않는다 (12/15 피드백)
  category: string;
  items: Record<string, any>;
  missing: string[];
  warnings: string[];
  questions: string[] | null;
  transcript: string | null;
}

async function api<T = void>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      'X-Paramedic-Id': PARAMEDIC_ID,
      ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path} → ${res.status} ${await res.text()}`);
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export async function createDispatch(lat: number, lng: number): Promise<number> {
  const me = await api<{ paramedicId: number; teamId: number }>(`/api/me?paramedicId=${PARAMEDIC_ID}`);
  const d = await api<{ id: number }>(
    '/api/dispatches',
    json('POST', { teamId: me.teamId, paramedicId: me.paramedicId, originLat: lat, originLng: lng })
  );
  return d.id;
}

export async function uploadVoice(dispatchId: number, uri: string): Promise<VoiceResult> {
  const form = new FormData();
  if (Platform.OS === 'web') {
    form.append('audio', await (await fetch(uri)).blob(), 'voice.webm');
  } else {
    // Expo 기본 fetch는 RN식 {uri, name, type}을 못 보낸다 (Unsupported FormDataPart). Blob 역할을 하는 File로 넘긴다
    form.append('audio', new File(uri));
  }
  return api<VoiceResult>(`/api/dispatches/${dispatchId}/voice`, { method: 'POST', body: form });
}

// AI가 뽑은 항목을 그대로 확정한다 (수정 화면은 아직 없음). KTAS는 대원이 고른 값
export function confirmPatient(dispatchId: number, items: Record<string, any>, ktasLevel: number) {
  const list = (v: unknown) => (Array.isArray(v) ? v.join(', ') : v ?? null);
  return api(
    `/api/dispatches/${dispatchId}/patient`,
    json('PUT', {
      age: items.age ?? null,
      sex: items.sex ?? null,
      chiefComplaint: items.chiefComplaint ?? items.emergencyType ?? null,
      consciousness: items.consciousness ?? null,
      vitalSigns: {
        bloodPressure: items.bloodPressure ?? null,
        pulse: items.pulse ?? null,
        spo2: items.spo2 ?? null,
        gcs: items.gcs ?? null,
        respiratoryRate: items.respiratoryRate ?? null, // NEWS2 위험도 색용 (12/15)
        temperature: items.temperature ?? null,
        oxygen: items.oxygen ?? null,
      },
      cprInProgress: items.cprInProgress ?? null,
      medications: list(items.medications),
      surgeryHistory: list(items.surgeryHistory),
      // 서버는 시간대 없는 LocalDateTime: AI가 주는 한국 시각 "2026-12-14T19:53+09:00" → "2026-12-14T19:53:00", 다른 형식은 버림
      onsetAt: /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?\+09:00$/.test(items.onsetTime ?? '')
        ? items.onsetTime.slice(0, 16) + ':00'
        : null,
      ktasLevel,
    })
  );
}

export const startCalls = (dispatchId: number) =>
  api(`/api/dispatches/${dispatchId}/calls/start`, { method: 'POST' });

export const getCalls = (dispatchId: number) =>
  api<ServerCall[]>(`/api/dispatches/${dispatchId}/calls`);

export const cancelAllCalls = (dispatchId: number) =>
  api(`/api/dispatches/${dispatchId}/calls`, { method: 'DELETE' });

export const selectHospital = (dispatchId: number, hospitalCallId: number) =>
  api(`/api/dispatches/${dispatchId}/select`, json('POST', { hospitalCallId }));

export const closeDispatch = (dispatchId: number) =>
  api(`/api/dispatches/${dispatchId}/close`, { method: 'POST' });
