import { Link } from 'react-router-dom';
import SupportTicketList from '../components/SupportTicketList';
import { useAuth } from '../context/useAuth';
import { hasCapability } from '../utils/authorization';

export default function MyTickets() {
  const { user } = useAuth();
  return <div className="mx-auto max-w-4xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-bold text-neutral-900">My tickets</h1>
      {hasCapability(user, 'support.create') && <Link to="/support/new"
        className="inline-flex min-h-11 items-center rounded-lg bg-primary-dark px-4 font-medium text-white">New ticket</Link>}
    </div>
    <SupportTicketList view="own" />
  </div>;
}
