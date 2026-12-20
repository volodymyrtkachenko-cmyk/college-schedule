// A service-worker fallback can outlive the outage. Use the live schedule status.
// When the device is offline and has nothing saved, the notice explains what to do first.
import HomePage from "../page";
import { OfflineFallbackNotice } from "../../components/OfflineFallbackNotice";

export default async function OfflineFallbackPage() {
  return (
    <>
      <OfflineFallbackNotice />
      {await HomePage()}
    </>
  );
}
