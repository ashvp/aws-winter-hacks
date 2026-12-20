import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';

let snsClient: SNSClient | null = null;

function getSnsClient(): SNSClient {
  if (!snsClient) {
    snsClient = new SNSClient({ region: process.env.AWS_REGION || 'ap-south-1' });
  }
  return snsClient;
}

export function getAlertsMode(): 'sns' | 'local-log' {
  return process.env.ALERTS_TOPIC_ARN ? 'sns' : 'local-log';
}

export async function publishAlert(subject: string, message: string, metadata?: Record<string, unknown>): Promise<boolean> {
  const topicArn = process.env.ALERTS_TOPIC_ARN;
  if (!topicArn) {
    return false;
  }
  try {
    await getSnsClient().send(
      new PublishCommand({
        TopicArn: topicArn,
        Subject: `[Blanket Run] ${subject}`.slice(0, 100),
        Message: metadata ? `${message}\n\nDetails: ${JSON.stringify(metadata)}` : message,
      })
    );
    return true;
  } catch (err) {
    console.warn('SNS publish skipped:', err instanceof Error ? err.message : String(err));
    return false;
  }
}
