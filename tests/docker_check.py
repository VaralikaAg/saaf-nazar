"""The real container image, one container per Lambda with its AWS memory and CPU, against a pretend AWS on this computer.

Needs Docker running. First: docker build --platform linux/arm64 --provenance=false -t saaf-nazar:test backend
Then: .venv/bin/python tests/docker_check.py
"""
import base64, json, pathlib, subprocess, sys, tempfile, time, urllib.request
R=str(pathlib.Path(__file__).resolve().parents[1]); sys.path[:0]=[R+"/backend",R+"/tests"]
import vision, local_aws, boto3, cv2
from scene import *
app=local_aws.start("admin"); P=local_aws.PORT
sns=boto3.client("sns"); sns.create_topic(Name="alerts")
boto3.client("ssm").put_parameter(Name="/saaf-nazar/telegram-token",Value="fake",Type="SecureString")
env={"AWS_ENDPOINT_URL":f"http://host.docker.internal:{P}","AWS_REGION":"ap-south-1","AWS_DEFAULT_REGION":"ap-south-1","AWS_ACCESS_KEY_ID":"test","AWS_SECRET_ACCESS_KEY":"test","TABLE":"t","BUCKET":"test-bucket","TOPIC_ARN":"arn:aws:sns:ap-south-1:123456789012:alerts","CLEAN_FUNCTION":"clean","TELEGRAM_CHAT_ID":"1"}
L={"api":(1024,25,.58),"tick":(512,50,.29),"clean":(3008,900,1.7),"notify":(512,50,.29)}; ports={}
def up(n):
    mem,to,cpu=L[n]
    subprocess.run(["docker","run","-d","--rm","--platform","linux/arm64","--name",f"sn-{n}","-m",f"{mem}m","--cpus",str(cpu),"--read-only","--tmpfs","/tmp:size=2g","-e",f"AWS_LAMBDA_FUNCTION_TIMEOUT={to}","-e",f"AWS_LAMBDA_FUNCTION_MEMORY_SIZE={mem}",*sum((["-e",f"{k}={v}"] for k,v in env.items()),[]),"-p","127.0.0.1:0:8080","saaf-nazar:test",f"app.{n}"],check=True,stdout=subprocess.DEVNULL)
    ports[n]=subprocess.run(["docker","port",f"sn-{n}","8080"],capture_output=True,text=True).stdout.split(":")[-1].strip(); time.sleep(2)
def inv(n,ev):
    t=time.time(); r=urllib.request.Request(f"http://127.0.0.1:{ports[n]}/2015-03-31/functions/function/invocations",json.dumps(ev).encode())
    out=json.loads(urllib.request.urlopen(r,timeout=900).read() or b"null"); return out,round(time.time()-t,2)
def call(m,p,key="",body=b"",kind="application/json"):
    raw=json.dumps(body).encode() if isinstance(body,dict) else body
    o,s=inv("api",{"requestContext":{"http":{"method":m}},"rawPath":p,"isBase64Encoded":True,"headers":{"x-key":key,"content-type":kind},"body":base64.b64encode(raw).decode()})
    if "statusCode" not in o: return "CRASH",o,s
    return o["statusCode"],json.loads(o["body"]),s
jpg=lambda i:cv2.imencode(".jpg",i)[1].tobytes()
try:
    for n in L: up(n)
    c,cam,s=call("POST","/cameras",app.token("owner","dock"),{"site":"dock","name":"Gate"}); print("create (cold)",c,s)
    C=f"/cameras/{cam['id']}"; k=cam["key"]
    c,o,s=call("PUT",C+"/reference",k,{"picture":base64.b64encode(jpg(scene())).decode(),"boxes":{"near":NEAR,"far":FAR}}); print("reference",c,s,o)
    for _ in range(3): c,o,s=call("POST",C+"/frames",k,jpg(degrade(scene(),"mist",.4)),"image/jpeg"); print("mist frame",c,s,o if c!=200 else o["state"])
    inc=o["incident"]; big=tempfile.mkdtemp()+"/c.mp4"; w=vision.writer(big,(W,H))
    for i in range(100): w.stdin.write(degrade(scene(100+3*i),"mist",.4,i).tobytes())
    w.stdin.close(); w.wait(); data=open(big,"rb").read()
    t=app.now()
    for n in range(6):
        c,post,s=call("POST",f"/incidents/{inc}/clips",k,{"start":t+n*10000})
        key=post["fields"]["key"]; boto3.client("s3").put_object(Bucket="test-bucket",Key=key,Body=data)
    print("clip links",c,s)
    for _ in range(3): c,o,s=call("POST",C+"/frames",k,jpg(scene()),"image/jpeg")
    print("clear again",c,o["state"])
    print("tick",inv("tick",{}))
    print("clean 60 s of video",W,"x",H,inv("clean",{"incident":inc}))
    c,o,s=call("GET","/sites/dock",cam["view_token"]); i=o["incidents"][0]; print("site",c,s,i["video"],i["recovered"])
    c,o,s=call("GET","/sites/dock/report",cam["view_token"]); print("report",c,s,o["cameras"])
    print("notify (fake token, so must fail cleanly):",str(inv("notify",{"Records":[{"Sns":{"Message":json.dumps({"incident":inc,"text":"x"})}}]}))[:200])
finally:
    for n in L:
        print("--",n,subprocess.run(["docker","logs",f"sn-{n}"],capture_output=True,text=True).stderr[-500:] if "-v" in sys.argv else subprocess.run(f"docker logs sn-{n} 2>&1 | grep -iE 'error|Max Memory|cleaned|refused' | tail -5",shell=True,capture_output=True,text=True).stdout)
        subprocess.run(["docker","stop","-t","1",f"sn-{n}"],stdout=subprocess.DEVNULL)
