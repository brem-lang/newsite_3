import { createFileRoute } from "@tanstack/react-router";
import { parseUnsubscribeSearch } from "@/lib/search";
import Unsubscribe from "@/pages/Unsubscribe";

export const Route = createFileRoute("/unsubscribe")({
  head: () => ({
    meta: [
      { name: "robots", content: "noindex, nofollow" },
      // The address holds the member's unsubscribe token.
      { name: "referrer", content: "no-referrer" },
      { title: "Unsubscribe — BidKita" },
      { name: "description", content: "Stop getting BidKita offers and news by email." },
    ],
  }),
  ssr: false,
  validateSearch: parseUnsubscribeSearch,
  component: Unsubscribe,
});
