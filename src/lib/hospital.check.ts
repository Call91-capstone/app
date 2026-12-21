// 도착 후 기록 비교 자가 확인 (앱에 테스트 도구가 없어 단독 실행):
//   npx tsc src/lib/hospital.ts src/lib/hospital.check.ts --ignoreConfig --outDir /tmp/hospital --module commonjs --target es2020 --skipLibCheck && node /tmp/hospital/hospital.check.js
import { BAD_FORMAT, compareArrival, mockHistory, summarizeDay } from './hospital';

const eq = (a: unknown, b: unknown, what: string) => {
  if (a !== b) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
};
const WORSE = '차이 있음 · 악화';

// 의식
eq(compareArrival('consciousness', '명료 (A)', '명료'), '일치', '명료 (A) = 명료');
eq(compareArrival('consciousness', '명료', '언어반응'), WORSE, '의식 나빠짐');
eq(compareArrival('consciousness', '명료하지 않음', '명료'), '차이 있음', '명료하지 않음은 명료가 아님');
eq(compareArrival('consciousness', '무반응', '명료'), '차이 있음', '의식 좋아짐');
eq(compareArrival('consciousness', null, '명료'), '차이 있음', '전달 값 없음');
eq(compareArrival('consciousness', '명료', '모름'), BAD_FORMAT, '모르는 실제 값');
// 혈압
eq(compareArrival('bloodPressure', '90/60', '80/50'), WORSE, '목업: 혈압 악화');
eq(compareArrival('bloodPressure', '90/60', '90/40'), WORSE, '이완기만 하락');
eq(compareArrival('bloodPressure', '90/60', '110/70'), '차이 있음', '혈압 오름');
eq(compareArrival('bloodPressure', '90/60', '90 / 60'), '일치', '공백');
eq(compareArrival('bloodPressure', '90/60', '90'), BAD_FORMAT, '이완기 빠짐');
eq(compareArrival('bloodPressure', '90/60', '9O/60'), BAD_FORMAT, '오타');
// SpO2
eq(compareArrival('spo2', 91, '91%'), '일치', '% 붙여도 일치');
eq(compareArrival('spo2', 91, '90%'), WORSE, 'SpO2 하락');
eq(compareArrival('spo2', 91, '91.5'), '차이 있음', '소수 오름');
eq(compareArrival('spo2', 93.5, '93'), WORSE, '소수 하락');
eq(compareArrival('spo2', 91, '150'), BAD_FORMAT, '범위 밖');
eq(compareArrival('spo2', null, '95'), '차이 있음', '전달 값 없음');
eq(compareArrival('spo2', 91, '  '), null, '아직 안 적음');
// 오늘의 수용 기록 집계
const sum = summarizeDay(mockHistory(), new Date());
eq(sum.received, 7, '받은 요청');
eq([sum.accepted, sum.rejected, sum.noAnswer, sum.cancelled, sum.inProgress].join(), '4,2,1,0,0', '결과별');
eq(Math.round(sum.avgReplySec!), 47, '평균 회신 (95+20+70+12+35+48)/6');
eq(sum.doctorChecked, 4, '담당의 확인');
eq(sum.acceptRate!.toFixed(3), (4 / 7).toFixed(3), '수용률: 수락/(수락+거절+무응답)');
const withOpen = summarizeDay([...mockHistory(), { ...mockHistory()[0], callId: -1, status: 'DIALING', respondedAt: null }], new Date());
eq(withOpen.acceptRate!.toFixed(3), (4 / 7).toFixed(3), '진행 중은 수용률 분모에서 뺌');
eq(withOpen.received, 8, '받은 요청에는 진행 중 포함');
const lateNoAnswer = summarizeDay([{ ...mockHistory()[0], respondedAt: mockHistory()[0].calledAt }], new Date());
eq(lateNoAnswer.avgReplySec, null, '무응답에 시각이 와도 평균에서 뺌');
eq(sum.recent[0].callId, -107, '최근 순');
eq(summarizeDay(mockHistory(), new Date(2000, 0, 1)).received, 0, '다른 날');
eq(summarizeDay([{ ...mockHistory()[0], doctorChecked: undefined }], new Date()).doctorChecked, null, 'server가 안 주면 모름');
console.log('hospital.check OK');
