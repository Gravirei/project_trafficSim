import { ChangePasswordForm } from '@/components/auth/ChangePasswordForm';
import { RequireSession } from '@/components/auth/RequireSession';

export default function ChangePasswordPage() {
  return (
    <RequireSession allow="password-change-required">
      <div className="grid min-h-screen place-items-center px-6">
        <ChangePasswordForm />
      </div>
    </RequireSession>
  );
}
