// NEWS2 (National Early Warning Score 2, 영국 왕립내과학회 RCP 2017) 성인 Scale 1.
// 12/15 교수님 피드백 2순위: 위험도 색은 AI 판단이 아니라 의료 현장에서 쓰는 점수표로 정한다.
// 구간 경계는 RCP NEWS2 차트 PDF에서 확인. 점수 숫자는 표준 NEWS2 표 (차트가 그림이라 글자 대조는 못 함, 팀이 원문 차트로 한 번 대조 필요).
// RCP: 총점은 모든 항목이 있을 때만 낸다 → 빠진 항목이 있으면 "최소 점수"로 표시.

export type News2Key = 'respiration' | 'spo2' | 'oxygen' | 'systolic' | 'pulse' | 'consciousness' | 'temperature';

export interface News2Param {
  key: News2Key;
  label: string;
  value: string | null; // 화면 표시용 (없으면 null)
  score: number | null; // 0~3, 측정 안 함이면 null
}

export interface News2Result {
  params: News2Param[];
  sum: number; // 측정된 항목 점수 합 (빠진 항목이 있으면 최소값)
  measured: number;
  complete: boolean;
  risk: 'low' | 'low-medium' | 'medium' | 'high';
}

const band = (v: number, rows: [number, number][]) => rows.find(([max]) => v <= max)![1];

const score = {
  respiration: (v: number) => band(v, [[8, 3], [11, 1], [20, 0], [24, 2], [Infinity, 3]]),
  spo2: (v: number) => band(v, [[91, 3], [93, 2], [95, 1], [Infinity, 0]]),
  systolic: (v: number) => band(v, [[90, 3], [100, 2], [110, 1], [219, 0], [Infinity, 3]]),
  pulse: (v: number) => band(v, [[40, 3], [50, 1], [90, 0], [110, 1], [130, 2], [Infinity, 3]]),
  temperature: (v: number) => band(v, [[35.0, 3], [36.0, 1], [38.0, 0], [39.0, 1], [Infinity, 2]]),
};

// 서버가 숫자를 문자열로 줄 수도 있다 ("88")
const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

export function news2(items: Record<string, any>): News2Result {
  const rr = num(items.respiratoryRate);
  const spo2 = num(items.spo2);
  const sbpMatch = /^(\d{2,3})\//.exec(items.bloodPressure ?? '');
  const sbp = sbpMatch ? Number(sbpMatch[1]) : null;
  const pulse = num(items.pulse);
  const temp = num(items.temperature);
  const oxygen: boolean | null = typeof items.oxygen === 'boolean' ? items.oxygen : null;
  // ACVPU: 명료(Alert)만 0, 그 밖(언어·통증반응, 무반응)은 3. "명료"라도 GCS가 15 미만이면 명료로 보지 않는다
  const gcs = num(items.gcs);
  const alert: boolean | null = items.consciousness
    ? items.consciousness === '명료' && (gcs == null || gcs === 15)
    : gcs != null
      ? gcs === 15
      : null;

  const params: News2Param[] = [
    { key: 'respiration', label: '호흡', value: rr != null ? `${rr}회` : null, score: rr != null ? score.respiration(rr) : null },
    { key: 'spo2', label: 'SpO₂', value: spo2 != null ? `${spo2}%` : null, score: spo2 != null ? score.spo2(spo2) : null },
    { key: 'oxygen', label: '산소', value: oxygen == null ? null : oxygen ? '투여' : '없음', score: oxygen == null ? null : oxygen ? 2 : 0 },
    { key: 'systolic', label: '수축기', value: sbp != null ? `${sbp}` : null, score: sbp != null ? score.systolic(sbp) : null },
    { key: 'pulse', label: '맥박', value: pulse != null ? `${pulse}` : null, score: pulse != null ? score.pulse(pulse) : null },
    { key: 'consciousness', label: '의식', value: alert == null ? null : alert ? '명료' : (items.consciousness ?? `GCS ${gcs}`), score: alert == null ? null : alert ? 0 : 3 },
    { key: 'temperature', label: '체온', value: temp != null ? `${temp}°` : null, score: temp != null ? score.temperature(temp) : null },
  ];
  const got = params.filter((p) => p.score != null);
  const sum = got.reduce((s, p) => s + p.score!, 0);
  // RCP 기준: 7 이상 높음, 5~6 중간, 한 항목이라도 3이면 낮음-중간, 그 밖 낮음 (빠진 항목이 있어도 최소값이라 위로만 틀림)
  const risk = sum >= 7 ? 'high' : sum >= 5 ? 'medium' : got.some((p) => p.score === 3) ? 'low-medium' : 'low';
  return { params, sum, measured: got.length, complete: got.length === params.length, risk };
}

export const SCORE_COLOR = ['#16A34A', '#EAB308', '#F97316', '#DC2626']; // 0 초록, 1 노랑, 2 주황, 3 빨강
export const RISK_LABEL = { low: '낮음', 'low-medium': '낮음-중간', medium: '중간', high: '높음' } as const;
export const RISK_COLOR = { low: '#16A34A', 'low-medium': '#EAB308', medium: '#F97316', high: '#DC2626' } as const;
