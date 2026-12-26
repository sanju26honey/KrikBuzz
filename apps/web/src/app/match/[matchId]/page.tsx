import { defaultMatches } from '@krikbuzz/engine';
import { MatchScreen } from '@/components/match-screen';

/** The known matches are built ahead, so the service worker can keep their pages for offline use. */
export const generateStaticParams = () => defaultMatches().map(({ id }) => ({ matchId: id }));

export default async function Page({ params }: { params: Promise<{ matchId: string }> }) {
  const { matchId } = await params;
  return <MatchScreen key={matchId} matchId={matchId} />;
}
