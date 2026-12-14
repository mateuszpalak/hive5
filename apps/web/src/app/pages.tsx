import { Link } from '@tanstack/react-router';
import { Compass } from 'lucide-react';
import { Button, EmptyState } from '@/ui';
import { useNavItems } from './shell/nav';
import { useSession } from './session';
import { shellMessages } from './messages';

export function HomePage() {
  const { user } = useSession();
  const navItems = useNavItems();
  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="text-2xl font-semibold">{shellMessages.t('home.hello', { name: user.name.split(' ')[0] ?? '' })}</h1>
      <p className="mt-1 text-muted">{shellMessages.t('home.start')}</p>
      <div className="mt-6 grid gap-3 sm:grid-cols-2">
        {navItems.map((item) => (
          <Link key={item.to} to={item.to} className="flex items-center gap-3 rounded-xl border border-border bg-surface p-4 transition-colors hover:border-accent/60">
            <span className="grid size-10 place-items-center rounded-lg bg-accent-soft text-accent-hover dark:text-accent">
              <item.icon className="size-5" />
            </span>
            <span className="font-medium">{item.label}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <EmptyState
      className="h-full"
      icon={<Compass />}
      title={shellMessages.t('notFound.title')}
      action={
        <Link to="/">
          <Button variant="primary">{shellMessages.t('notFound.home')}</Button>
        </Link>
      }
    />
  );
}
