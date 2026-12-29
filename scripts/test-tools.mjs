// scripts/test-tools.mjs — runs every ScamLens tool on sample inputs and prints the results.
// Usage: npm run test:tools
import { runTool, extractEntities } from "../lib/tools.js";

const CASES = [
  ["check_url", { url: "http://sbi-yono-kyc-verify.top/login" }],
  ["check_url", { url: "https://www.sbi.co.in/" }],
  ["check_url", { url: "https://axis.bank.in/" }],
  ["check_url", { url: "paytrn.com" }],
  ["check_url", { url: "http://amazon-offer.xyz/claim" }],
  ["check_url", { url: "http://192.168.1.1/login" }],
  ["check_url", { url: "not a url at all" }],
  ["check_upi_id", { upi_id: "sellerhelp.refund@ybl" }],
  ["check_upi_id", { upi_id: "canteen.store@oksbi" }],
  ["check_upi_id", { upi_id: "someone@unknownhandle" }],
  ["check_upi_id", { upi_id: "not-a-upi" }],
  ["check_phone", { number: "+91 98765 43210" }],
  ["check_phone", { number: "+44 7700 900123" }],
  ["check_phone", { number: "1800 123 4567" }],
  ["check_phone", { number: "022 1234 5678" }],
  ["check_phone", { number: "1930" }],
  ["check_phone", { number: "0091 98765 43210" }],
  ["check_phone", { number: "+1 415 555 2671" }],
  ["check_phone", { number: "hello" }],
];

for (const [tool, args] of CASES) {
  const started = Date.now();
  const result = await runTool(tool, args);
  const ms = Date.now() - started;
  console.log(`\n### ${tool} ${JSON.stringify(args)}  (${ms} ms)`);
  console.log(JSON.stringify(result, null, 2));
}

// Quick check of the safety-net entity extractor.
const sample = "Pay Rs.5000 to sellerhelp.refund@ybl or call +44 7700 900123 / 9876543210. Link: http://sbi-yono-kyc-verify.top/login and t.me/amazon_parttime_hr_desk. Ref 436512998012. VPA canteen.store@oksbi";
console.log("\n### extractEntities(sample)");
console.log(JSON.stringify(extractEntities(sample), null, 2));
