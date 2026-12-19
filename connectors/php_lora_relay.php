<?php
/**
 * ResQNet PHP LoRa-to-HTTP Gateway Relay
 * Forwards genuine SX1262 LoRa compact frames or JSON telemetry from a field
 * receiver station to the ResQNet Python ingestion server and verifies ACK.
 */

declare(strict_types=1);

$resqnetEndpoint = getenv('RESQNET_ENDPOINT') ?: 'http://127.0.0.1:8080/api/v1/telemetry/incident';

function forwardTelemetryToResQNet(string $endpoint, string $payload, bool $isJson = true): array
{
    $ch = curl_init($endpoint);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $payload,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 5,
        CURLOPT_HTTPHEADER => [
            'Content-Type: ' . ($isJson ? 'application/json' : 'text/plain'),
            'X-ResQNet-Gateway: PHP-RELAY-v3.2',
        ],
    ]);

    $responseBody = curl_exec($ch);
    $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $curlErr = curl_error($ch);
    curl_close($ch);

    if ($responseBody === false) {
        return ['ok' => false, 'status' => 0, 'error' => $curlErr];
    }

    $decoded = json_decode($responseBody, true);
    return [
        'ok' => $httpCode === 200 || $httpCode === 201,
        'status' => $httpCode,
        'ack_token' => $decoded['ack_token'] ?? null,
        'deduplicated' => $decoded['deduplicated'] ?? false,
    ];
}

// CLI usage: php php_lora_relay.php "RQ|INC-...|..."
if (PHP_SAPI === 'cli' && isset($argv[1])) {
    $rawInput = trim($argv[1]);
    $isJson = str_starts_with($rawInput, '{');
    $result = forwardTelemetryToResQNet($resqnetEndpoint, $rawInput, $isJson);
    echo json_encode($result, JSON_PRETTY_PRINT) . PHP_EOL;
}
