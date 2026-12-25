import { useRef, type ReactNode } from "react";
import { LegalToc, SiteFooter, SiteNav } from "@/components/SiteFooter";
import "./LandingPage.css";

/** Shell of the long legal pages (privacy, terms): nav, title, body, contents list and footer. */
export function LegalPage({ title, effectiveDate, children }: { title: string; effectiveDate: string; children: ReactNode }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  return (
    <div className="landing">
      <SiteNav />

      <section className="l-legal">
        <div className="site-wrap l-legal-layout">
          <div className="l-legal-inner">
            <div className="l-legal-label">Legal</div>
            <h1 className="l-legal-title">{title}</h1>
            <p className="l-legal-meta">Effective date: {effectiveDate}</p>

            <div className="l-legal-body" ref={bodyRef}>{children}</div>
          </div>
          <LegalToc bodyRef={bodyRef} />
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
