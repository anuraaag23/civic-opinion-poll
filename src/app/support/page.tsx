import type { Metadata } from 'next';
import { SupportClient } from './SupportClient';

export const metadata: Metadata = {
  title: 'Support, Feedback & Citizen Grievance',
  description:
    'Contact Mera Vote, report bugs or privacy concerns, submit feedback, or support the independent civic opinion polling platform.',
};

export default function SupportPage() {
  return <SupportClient />;
}
