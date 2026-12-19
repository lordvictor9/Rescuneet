/**
 * ResQNet Node.js / JavaScript LoRa-to-HTTP Gateway Forwarder
 * Reads genuine SX1262 LoRa serial gateway frames from stdin or serial bridge
 * and relays them to ResQNet until an explicit ACK token is received.
 */

const ENDPOINT = process.env.RESQNET_ENDPOINT || "http://127.0.0.1:8080/api/v1/telemetry/incident";

export async function forwardFrame(rawFrame, gatewayId = "SX1262-NODE-GW-01") {
  const isJson = rawFrame.trim().startsWith("{");
  const body = isJson
    ? rawFrame
    : JSON.stringify({ raw_lora_frame: rawFrame.trim(), gateway_id: gatewayId });

  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-ResQNet-Gateway": "NODEJS-RELAY-v3.2",
    },
    body,
  });

  const data = await response.json();
  if (!response.ok || data.status !== "ACK") {
    throw new Error(`ResQNet ingestion failed (${response.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

if (process.argv[2]) {
  forwardFrame(process.argv[2])
    .then((res) => console.log(JSON.stringify(res, null, 2)))
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
