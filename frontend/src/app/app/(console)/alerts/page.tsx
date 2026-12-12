import { redirect } from 'next/navigation';

/**
 * Alerts now live inside the Agent inbox, where the agent's triage note and
 * the incident they belong to sit next to them. This route only exists so
 * links handed out before that change still land on the right folder.
 */
export default function AlertsRedirect() {
  redirect('/app/inbox?folder=alert');
}
