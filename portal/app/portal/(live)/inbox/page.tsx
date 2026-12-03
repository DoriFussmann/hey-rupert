import { redirect } from "next/navigation";

// The Investor Inbox now lives on the Live Campaign page, behind the toggle.
export default function InboxPage() {
  redirect("/portal/live-campaign?view=inbox");
}
