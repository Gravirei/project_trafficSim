import { InviteForm } from '@/components/auth/InviteForm';

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main className="invite-page">
      <InviteForm token={token} />
    </main>
  );
}
