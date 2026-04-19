import https from 'https';
import { URL } from 'url';
import {
  S3FilesClient,
  CreateFileSystemCommand,
  GetFileSystemCommand,
  CreateMountTargetCommand,
  GetMountTargetCommand,
  ListMountTargetsCommand,
  DeleteMountTargetCommand,
  CreateAccessPointCommand,
  ListAccessPointsCommand,
  DeleteAccessPointCommand,
  DeleteFileSystemCommand,
} from '@aws-sdk/client-s3files';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const s3files = new S3FilesClient({});
const s3 = new S3Client({});

async function cfnRespond(event, context, status, data, physicalId) {
  const body = JSON.stringify({
    Status: status,
    Reason: `Log stream: ${context.logStreamName}`,
    PhysicalResourceId: physicalId ?? context.logStreamName,
    StackId: event.StackId,
    RequestId: event.RequestId,
    LogicalResourceId: event.LogicalResourceId,
    Data: data ?? {},
  });
  const url = new URL(event.ResponseURL);
  await new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'PUT',
        headers: { 'Content-Type': '', 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => resolve(res.statusCode)
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function pollUntil(fn, targetStatus, errorStatus = 'error', attempts = 40, intervalMs = 5000) {
  for (let i = 0; i < attempts; i++) {
    const { status, statusMessage } = await fn();
    if (status === targetStatus) return;
    if (status === errorStatus) throw new Error(`Resource entered error state: ${statusMessage}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for status: ${targetStatus}`);
}

const TEST_FILES = {
  'welcome.txt': [
    'Welcome to S3 Files!',
    '',
    'This file was uploaded via AWS CloudFormation during stack deployment.',
    'S3 Files provides POSIX-compatible file system access to your S3 bucket.',
    'The same objects are reachable via both s3:// and an NFS mount path.',
    '',
  ].join('\n'),

  'data/cities.csv': [
    'city,country,population',
    'Tokyo,Japan,13960000',
    'Delhi,India,32226000',
    'Shanghai,China,24870000',
    'Sao Paulo,Brazil,12325000',
    'Mexico City,Mexico,9209944',
    'Cairo,Egypt,10107125',
    '',
  ].join('\n'),

  'data/countries.txt': ['Japan', 'Germany', 'Brazil', 'Canada', 'Australia', 'South Korea', 'Netherlands', 'Switzerland', ''].join('\n'),

  'config/settings.json':
    JSON.stringify(
      { version: '1.0', region: process.env.AWS_REGION, features: { versioning: true, posixAccess: true }, createdBy: 'CloudFormation' },
      null,
      2
    ) + '\n',
};

async function uploadTestFiles(bucketName) {
  await Promise.all(
    Object.entries(TEST_FILES).map(([key, body]) =>
      s3.send(new PutObjectCommand({ Bucket: bucketName, Key: key, Body: body }))
    )
  );
}

async function destroyAll(fileSystemId) {
  const [{ accessPoints = [] }, { mountTargets = [] }] = await Promise.all([
    s3files.send(new ListAccessPointsCommand({ fileSystemId })),
    s3files.send(new ListMountTargetsCommand({ fileSystemId })),
  ]);

  await Promise.all(
    accessPoints.map((ap) => s3files.send(new DeleteAccessPointCommand({ accessPointId: ap.accessPointId })))
  );

  await Promise.all(
    mountTargets.map((mt) => s3files.send(new DeleteMountTargetCommand({ mountTargetId: mt.mountTargetId })))
  );

  if (accessPoints.length + mountTargets.length > 0) {
    await new Promise((r) => setTimeout(r, 10000));
  }

  await s3files.send(new DeleteFileSystemCommand({ fileSystemId }));
}

export async function handler(event, context) {
  const { RequestType, ResourceProperties, PhysicalResourceId } = event;
  const { BucketName, RoleArn, SubnetId, SecurityGroupId } = ResourceProperties;

  try {
    if (RequestType === 'Create') {
      const { fileSystemId } = await s3files.send(
        new CreateFileSystemCommand({
          bucket: `arn:aws:s3:::${BucketName}`,
          roleArn: RoleArn,
          acceptBucketWarning: true,
          tags: [{ key: 'Name', value: 'demo-filesystem' }],
        })
      );

      await pollUntil(
        () => s3files.send(new GetFileSystemCommand({ fileSystemId })),
        'available'
      );

      const { mountTargetId } = await s3files.send(
        new CreateMountTargetCommand({
          fileSystemId,
          subnetId: SubnetId,
          securityGroups: [SecurityGroupId],
        })
      );

      await pollUntil(
        () => s3files.send(new GetMountTargetCommand({ mountTargetId })),
        'available'
      );

      const { accessPointId, accessPointArn } = await s3files.send(
        new CreateAccessPointCommand({
          fileSystemId,
          posixUser: { uid: 1000, gid: 1000 },
          rootDirectory: { path: '/' },
          tags: [{ key: 'Name', value: 'lambda-access-point' }],
        })
      );

      await uploadTestFiles(BucketName);

      await cfnRespond(event, context, 'SUCCESS', { FileSystemId: fileSystemId, MountTargetId: mountTargetId, AccessPointId: accessPointId, AccessPointArn: accessPointArn }, fileSystemId);
    } else if (RequestType === 'Update') {
      const fileSystemId = PhysicalResourceId;

      const [{ mountTargets = [] }, { accessPoints = [] }] = await Promise.all([
        s3files.send(new ListMountTargetsCommand({ fileSystemId })),
        s3files.send(new ListAccessPointsCommand({ fileSystemId })),
      ]);

      let mountTargetId = mountTargets[0]?.mountTargetId;
      if (!mountTargetId) {
        ({ mountTargetId } = await s3files.send(
          new CreateMountTargetCommand({ fileSystemId, subnetId: SubnetId, securityGroups: [SecurityGroupId] })
        ));
        await pollUntil(() => s3files.send(new GetMountTargetCommand({ mountTargetId })), 'available');
      }

      let { accessPointId, accessPointArn } = accessPoints[0] ?? {};
      if (!accessPointArn) {
        ({ accessPointId, accessPointArn } = await s3files.send(
          new CreateAccessPointCommand({
            fileSystemId,
            posixUser: { uid: 1000, gid: 1000 },
            rootDirectory: { path: '/' },
            tags: [{ key: 'Name', value: 'lambda-access-point' }],
          })
        ));
      }

      await cfnRespond(event, context, 'SUCCESS', { FileSystemId: fileSystemId, MountTargetId: mountTargetId, AccessPointId: accessPointId, AccessPointArn: accessPointArn }, fileSystemId);
    } else if (RequestType === 'Delete') {
      if (PhysicalResourceId?.startsWith('fs-')) {
        await destroyAll(PhysicalResourceId);
      }
      await cfnRespond(event, context, 'SUCCESS', {}, PhysicalResourceId);
    }
  } catch (err) {
    console.error(err);
    await cfnRespond(event, context, 'FAILED', { Error: err.message }, PhysicalResourceId ?? 'error');
  }
}
