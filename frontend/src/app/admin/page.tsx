import type { Metadata } from "next";

import { AdminConsole } from "@/components/admin/admin-console";
import { SiteFooter } from "@/components/site/site-footer";
import { SiteHeader } from "@/components/site/site-header";

export const metadata: Metadata = { title: "Admin", robots: { index: false } };

export default function AdminPage() {
  return (
    <>
      <SiteHeader />
      <main id="main">
        <AdminConsole />
      </main>
      <SiteFooter />
    </>
  );
}
