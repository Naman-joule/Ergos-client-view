import { redirect } from 'next/navigation';
import { currentUser } from '@/lib/auth';
import { safeNext } from '@/lib/safe-next';
import { iconSvg } from '@/lib/ui/icon-svg';
import { LoginForm } from './LoginForm';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const next = safeNext(Array.isArray(sp.next) ? sp.next[0] : sp.next);
  if (await currentUser().catch(() => null)) redirect(next);
  return (
    <main className="ecv-login">
      <div className="ecv-login__wrap">
        <section className="ecv-login__brand" aria-label="About ergOS">
          <span className="eg-wordmark ecv-login__mark">erg<i>OS</i></span>
          <h2 className="ecv-login__pitch">Your energy, <em>settled</em> and saved.</h2>
          <ul className="ecv-login__points">
            <li><span aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg('gauge', 18) }} />Meter data for every plant, every 15 minutes</li>
            <li><span aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg('exchange', 18) }} />IEX and solar settled against consumption, slot by slot</li>
            <li><span aria-hidden="true" dangerouslySetInnerHTML={{ __html: iconSvg('rupee', 18) }} />Realised savings against your DISCOM bill</li>
          </ul>
          <p className="ecv-login__by">Joulewise · Energy management platform</p>
        </section>
        <section className="eg-card ecv-login__card">
          <h1 className="ecv-login__title">Sign in to your <em>energy</em> view</h1>
          <p className="eg-muted">Use the email your Joulewise account manager registered for you.</p>
          <LoginForm next={next} mailSvg={iconSvg('user', 16)} lockSvg={iconSvg('shield', 16)} />
          <p className="ecv-login__help eg-muted">
            Forgot your password or locked out? {process.env.NEXT_PUBLIC_SUPPORT_EMAIL
              ? <>Email <a href={`mailto:${process.env.NEXT_PUBLIC_SUPPORT_EMAIL}?subject=ergOS%20password%20reset`}>{process.env.NEXT_PUBLIC_SUPPORT_EMAIL}</a> and we’ll reset it.</>
              : 'Ask your Joulewise account manager to reset it.'}
          </p>
        </section>
      </div>
    </main>
  );
}
