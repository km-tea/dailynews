// 매일 07:00(KST) = 22:00(UTC)에 초안 생성을 시작합니다.
export default async () => {
  await fetch(process.env.URL + '/.netlify/functions/generate-background', {
    method: 'POST', headers: { 'x-key': process.env.ADMIN_PASSWORD }, body: '{}'
  });
};
export const config = { schedule: '0 22 * * *' };
