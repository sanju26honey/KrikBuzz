import { MatchScreen } from '@/components/match-screen';

export default async function Page({ params }: { params: Promise<{ matchId: string }> }) {
  const { matchId } = await params;
  return <MatchScreen key={matchId} matchId={matchId} />;
}
