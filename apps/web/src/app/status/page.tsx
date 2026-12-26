import type { Metadata } from 'next';
import { Status } from '@/components/status';

export const metadata: Metadata = { title: 'Server status' };

export default function Page() {
  return <Status />;
}
