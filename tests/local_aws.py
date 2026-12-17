"""A pretend AWS on this computer (moto), with the Lambda-to-Lambda calls made directly."""
import os
import socket
import threading

with socket.socket() as free:  # any free port, so tests can run beside dev.py
    free.bind(("127.0.0.1", 0))
    PORT = free.getsockname()[1]
os.environ |= {"AWS_ENDPOINT_URL": f"http://127.0.0.1:{PORT}", "AWS_REGION": "ap-south-1", "AWS_DEFAULT_REGION": "ap-south-1",
               "AWS_ACCESS_KEY_ID": "test", "AWS_SECRET_ACCESS_KEY": "test", "TABLE": "t", "BUCKET": "test-bucket",
               "TOPIC_ARN": "arn:aws:sns:ap-south-1:123456789012:alerts", "CLEAN_FUNCTION": "clean", "TELEGRAM_CHAT_ID": "1"}

import boto3
from moto.server import ThreadedMotoServer

sent = []  # every alert, as the notify Lambda would receive it


def start(admin_key):
    ThreadedMotoServer(ip_address="127.0.0.1", port=PORT, verbose=False).start()
    boto3.client("dynamodb").create_table(
        TableName="t", BillingMode="PAY_PER_REQUEST",
        AttributeDefinitions=[{"AttributeName": k, "AttributeType": "S"} for k in ("pk", "sk")],
        KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}, {"AttributeName": "sk", "KeyType": "RANGE"}])
    s3 = boto3.client("s3")
    s3.create_bucket(Bucket="test-bucket", CreateBucketConfiguration={"LocationConstraint": "ap-south-1"})
    s3.put_bucket_cors(Bucket="test-bucket", CORSConfiguration={"CORSRules": [
        {"AllowedOrigins": ["*"], "AllowedMethods": ["GET", "POST"], "AllowedHeaders": ["*"]}]})
    boto3.client("ssm").put_parameter(Name="/saaf-nazar/admin-key", Value=admin_key, Type="SecureString")
    import app

    def publish(text, data):
        sent.append(data | {"text": text})
        print("\n--- message to the person on duty ---\n" + text + "\n", flush=True)

    def start_clean(incident_id):
        if app.change(app.incident_key(incident_id), {"video": "working", "video_at": app.now()}, "attribute_not_exists(video)"):
            threading.Thread(target=app.clean, args=({"incident": incident_id}, None)).start()

    app.publish, app.start_clean = publish, start_clean
    app.second_opinion = lambda reference, current: None  # no Bedrock here
    return app
