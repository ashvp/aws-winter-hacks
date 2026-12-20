import {
  CodeDeployClient,
  PutLifecycleEventHookExecutionStatusCommand,
} from '@aws-sdk/client-codedeploy';
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';

interface CodeDeployLifecycleEvent {
  DeploymentId: string;
  LifecycleEventHookExecutionId: string;
}

const region = process.env.AWS_REGION || 'ap-south-1';
const codeDeploy = new CodeDeployClient({ region });
const lambdaClient = new LambdaClient({ region });

export async function handler(event: CodeDeployLifecycleEvent) {
  const deploymentId = event.DeploymentId;
  const executionId = event.LifecycleEventHookExecutionId;
  const targetArn = process.env.NEW_VERSION_ARN;

  let status: 'Succeeded' | 'Failed' = 'Failed';

  try {
    if (!targetArn) {
      throw new Error('NEW_VERSION_ARN environment variable is missing.');
    }

    // Synthetic API Gateway HTTP v2 health check against the new Green version BEFORE shifting traffic
    const invokeRes = await lambdaClient.send(
      new InvokeCommand({
        FunctionName: targetArn,
        InvocationType: 'RequestResponse',
        Payload: Buffer.from(
          JSON.stringify({
            rawPath: '/api/health',
            requestContext: { http: { method: 'GET', path: '/api/health' } },
            headers: { 'x-request-id': `pretraffic-${deploymentId}` },
          })
        ),
      })
    );

    if (invokeRes.FunctionError) {
      throw new Error(`Lambda function error: ${invokeRes.FunctionError}`);
    }

    const rawPayload = invokeRes.Payload
      ? Buffer.from(invokeRes.Payload).toString('utf8')
      : '{}';
    const response = JSON.parse(rawPayload) as { statusCode?: number; body?: string };
    const body = response.body ? (JSON.parse(response.body) as { ok?: boolean }) : {};

    if (response.statusCode === 200 && body.ok === true) {
      console.log('PreTraffic smoke check PASSED for', targetArn);
      status = 'Succeeded';
    } else {
      console.error('PreTraffic smoke check FAILED:', rawPayload);
    }
  } catch (err) {
    console.error('PreTraffic smoke hook exception:', err);
    status = 'Failed';
  } finally {
    await codeDeploy.send(
      new PutLifecycleEventHookExecutionStatusCommand({
        deploymentId,
        lifecycleEventHookExecutionId: executionId,
        status,
      })
    );
  }

  return { status };
}
