import { LoginForm } from '@/components/auth/LoginForm';
import { RequireSession } from '@/components/auth/RequireSession';

export default function LoginPage() {
  return (
    <RequireSession allow="anonymous">
      <div className="grid min-h-screen place-items-center px-6">
        <LoginForm />
      </div>
    </RequireSession>
  );
}
