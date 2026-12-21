// NEWS2 점수표 자가 확인 (앱에 테스트 도구가 없어 단독 실행):
//   npx tsc src/lib/news2.ts src/lib/news2.check.ts --ignoreConfig --outDir /tmp/news2 --module commonjs && node /tmp/news2/news2.check.js
import { news2 } from './news2';

const eq = (a: unknown, b: unknown, what: string) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const s = (items: Record<string, any>) => Object.fromEntries(news2(items).params.map((p) => [p.key, p.score]));

// 구간 경계 (RCP NEWS2 차트)
eq([8, 9, 11, 12, 20, 21, 24, 25].map((v) => s({ respiratoryRate: v }).respiration), [3, 1, 1, 0, 0, 2, 2, 3], '호흡');
eq([91, 92, 93, 94, 95, 96].map((v) => s({ spo2: v }).spo2), [3, 2, 2, 1, 1, 0], 'SpO2');
eq([90, 91, 100, 101, 110, 111, 219, 220].map((v) => s({ bloodPressure: `${v}/60` }).systolic), [3, 2, 2, 1, 1, 0, 0, 3], '수축기');
eq([40, 41, 50, 51, 90, 91, 110, 111, 130, 131].map((v) => s({ pulse: v }).pulse), [3, 1, 1, 0, 0, 1, 1, 2, 2, 3], '맥박');
eq([35.0, 35.1, 36.0, 36.1, 38.0, 38.1, 39.0, 39.1].map((v) => s({ temperature: v }).temperature), [3, 1, 1, 0, 0, 1, 1, 2], '체온');
eq([s({ oxygen: true }).oxygen, s({ consciousness: '언어반응' }).consciousness, s({ gcs: 15 }).consciousness], [2, 3, 0], '산소·의식');
eq(s({ consciousness: '명료', gcs: 8 }).consciousness, 3, '명료인데 GCS 8');
eq(s({ spo2: '88', pulse: '135' }), { ...s({}), spo2: 3, pulse: 3 }, '문자열 숫자');

// 총점과 위험도: 모든 항목이 있어야 총점, 빠지면 최소값
const full = news2({ respiratoryRate: 22, spo2: 94, oxygen: false, bloodPressure: '105/70', pulse: 112, consciousness: '명료', temperature: 38.5 });
eq([full.sum, full.complete, full.risk], [7, true, 'high'], '총점');
const one = news2({ spo2: 90 });
eq([one.sum, one.complete, one.risk, one.measured], [3, false, 'low-medium', 1], '한 항목 3점');
console.log('NEWS2 자가 확인 OK');
