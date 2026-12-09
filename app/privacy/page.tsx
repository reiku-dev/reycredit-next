import type { Metadata } from "next";
import { LegalPage, H2, UL } from "@/components/app/legal-page";
import { publicCompany } from "@/lib/public-config";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Privacy Policy", alternates: { canonical: "/privacy" }, openGraph: { url: "/privacy", title: "Privacy Policy · Rey Credit" } };

export default async function PrivacyPage() {
  const c = await publicCompany();
  const contact = [c.email && `email ${c.email}`, c.phone && `call ${c.phone}`].filter(Boolean).join(" or ");
  return (
    <LegalPage title="Privacy Policy" updated="December 6, 2026" name={c.name} registration={c.registration}>
      <p>
        This policy explains what personal information {c.name} (&ldquo;we&rdquo;) collects from borrowers who use this website and app, why we collect it, who we share it with and what
        choices you have. We handle your information in line with the Data Privacy Act of 2012 (Republic Act No. 10173) and its rules.
      </p>

      <section>
        <H2>1. Who is responsible for your information</H2>
        <p>
          {c.name}{c.address ? `, ${c.address}` : ""}, decides how your information is used for your loan account.
          {contact ? <> For any privacy question or request, {contact}.</> : null}
        </p>
      </section>

      <section>
        <H2>2. What we collect</H2>
        <UL>
          <li><strong>About you:</strong> your name, email address, contact number, address and valid ID number.</li>
          <li><strong>About your loan:</strong> the amount borrowed, rates and charges, schedule, payments and receipts, balances, statements and your loan agreement.</li>
          <li><strong>Sign-in and security:</strong> your password, kept only in a scrambled (hashed) form, and a record of failed sign-in attempts so we can lock an account that is being guessed at.</li>
          <li><strong>Messages we send you:</strong> a record of the emails we send (type, time, whether it was delivered, and a copy of the message).</li>
          <li><strong>Notifications on your phone, only if you turn them on:</strong> the address your browser or phone gives us to deliver notifications, and the type of device.</li>
          <li><strong>On your device:</strong> a cookie that keeps you signed in, and your light or dark choice. We do not use advertising or tracking cookies.</li>
        </UL>
      </section>

      <section>
        <H2>3. Why we use it</H2>
        <UL>
          <li>To set up and manage your loan: billing, recording payments, statements, reminders and collecting what is due.</li>
          <li>To confirm who you are and keep your account secure.</li>
          <li>To tell you what you need to know: statements, due dates, receipts, changes to your account and announcements.</li>
          <li>To keep records and meet legal, accounting and regulatory requirements.</li>
          <li>To send notifications to your phone, only if you agree. You can turn them off at any time from the bell in your portal or in your phone settings.</li>
        </UL>
      </section>

      <section>
        <H2>4. Who we share it with</H2>
        <p>We do not sell your information. We share it only where needed:</p>
        <UL>
          <li><strong>Service providers</strong> that run this service for us: web hosting, the database that stores our records, email delivery, and the notification services of your phone or browser.</li>
          <li><strong>Banks or payment partners</strong> involved in your loan, only as far as needed to process it.</li>
          <li><strong>Government agencies, regulators or courts</strong> when the law or a valid order requires it.</li>
        </UL>
        <p className="mt-3">These providers may keep their servers outside the Philippines. We use providers that protect data in transit and at rest.</p>
      </section>

      <section>
        <H2>5. How long we keep it</H2>
        <p>
          For as long as your account is active and for as long afterward as we need to meet legal, accounting and regulatory requirements and to deal with questions or claims about your loan.
          After that we delete the information or make it anonymous.
        </p>
      </section>

      <section>
        <H2>6. How we protect it</H2>
        <UL>
          <li>Everything travels over an encrypted (HTTPS) connection.</li>
          <li>Passwords are stored hashed and an account locks after repeated wrong attempts.</li>
          <li>You only ever see your own loans. Only authorized people on our side can see account records.</li>
          <li>Changes to your details go through an approval step, so a stranger cannot quietly change them.</li>
        </UL>
        <p className="mt-3">No system is perfectly secure. If a breach puts your information at risk, we will tell you and the National Privacy Commission as the law requires.</p>
      </section>

      <section>
        <H2>7. Your rights</H2>
        <p>Under the Data Privacy Act you have the right to:</p>
        <UL>
          <li>be informed about how your information is used (this page);</li>
          <li>access the information we hold about you (see <strong>Profile</strong> in your portal, or ask us);</li>
          <li>correct it: use <strong>Request edit</strong> in your Profile and we will review it;</li>
          <li>object to certain uses, and withdraw your consent where we rely on it;</li>
          <li>ask us to suspend, block or delete your information, which we will do unless we must keep it for legal or loan record purposes;</li>
          <li>receive a copy of your information in a usable format;</li>
          <li>claim compensation if you were harmed by misuse of your information;</li>
          <li>complain to the National Privacy Commission (privacy.gov.ph).</li>
        </UL>
        <p className="mt-3">We reply to requests as quickly as we can. We may need to confirm your identity first.</p>
      </section>

      <section>
        <H2>8. Minors</H2>
        <p>Our loans are for adults. We do not knowingly collect information about anyone under 18.</p>
      </section>

      <section>
        <H2>9. Changes to this policy</H2>
        <p>If we change this policy, we will post the new version here with a new date. For big changes we will also tell you by email or in the portal.</p>
      </section>

      <section>
        <H2>10. Contact</H2>
        <p>{contact ? <>To ask a question or use any of your rights, {contact}.</> : <>To ask a question or use any of your rights, use the contact details in your portal.</>}{c.hours ? ` Office hours: ${c.hours}.` : ""}</p>
      </section>
    </LegalPage>
  );
}
