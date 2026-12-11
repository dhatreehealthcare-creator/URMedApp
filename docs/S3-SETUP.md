# Setting up Amazon S3 for Medby

S3 will hold prescriptions, drug licences, delivery photos and purchase invoices. The code is ready; these are the steps for the AWS account owner. Nothing here has been tried against a real AWS account yet.

## 1. Create the bucket

1. Sign in to AWS and open **S3 → Create bucket**.
2. Region: **Asia Pacific (Mumbai) `ap-south-1`**.
3. Name: something like `medby-documents-live` (names are shared worldwide, so it must be unused).
4. Keep **Block all public access** ticked.
5. Turn **Bucket Versioning** on, so a deleted file can be recovered.
6. Keep default encryption (SSE-S3).

## 2. Create a user that can only use that bucket

1. Open **IAM → Policies → Create policy**, choose JSON, and paste this, replacing the bucket name:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::medby-documents-live/*"
    },
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::medby-documents-live"
    }
  ]
}
```

(`ListBucket` lets a missing file be reported as "not found" instead of "access denied".)

2. Open **IAM → Users → Create user** (no console access), attach the policy.
3. In the user, **Security credentials → Create access key** (type: application running outside AWS).

## 3. Give the settings to the app

Enter these yourself in the Cloudflare dashboard (**Workers → your worker → Settings → Variables and Secrets**). Never send the keys by email or chat, and never put them in the code.

| Name | Type | Value |
|---|---|---|
| `URMED_DOCUMENT_STORAGE` | Text | `s3` |
| `S3_BUCKET` | Text | your bucket name |
| `S3_REGION` | Text | `ap-south-1` |
| `S3_ACCESS_KEY_ID` | Secret | from step 2 |
| `S3_SECRET_ACCESS_KEY` | Secret | from step 2 |

## 4. Check it

Upload a prescription as a customer, open it as the pharmacy, and confirm the file appears in the bucket. Opening the file's S3 address directly in a browser must be refused.

## Files already uploaded

Switching storage does not move old files. The test site's files are in Supabase and would no longer open after switching. A new live site starts empty, so nothing needs moving there.
