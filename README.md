# Saaf Nazar (साफ़ नज़र)

When a security camera goes white on a winter night, Saaf Nazar tells the person on duty **whether to wipe the lens or go and stand there**, in Hindi and English. When the camera can see again, it delivers **a clean video of the time it was blind**, next to the untouched original.

Built for WeMakeDevs × AWS Winter Hacks, December 2026.

## How it works

1. An old phone becomes the camera. Once, on a clear day, you take a clear picture and tap one object close by and one far away.
2. Every minute (every 10 seconds once the view gets worse) the phone sends a frame. The server measures how much detail is left near and far, compared with the clear picture:
   - **Mist on the lens** dims near and far alike → "Wipe the lens."
   - **Fog** dims far things much more than near ones → "It is fog, wiping will not help. Go and stand there."
   - **Near and far dimmed alike, while another camera is also losing its view**: dew can settle on every lens at once, so this may be mist or fog → "Wipe once. If it stays white, go and stand there."
   - It also spots a covered camera, darkness, and a camera that stops sending.
3. Three bad frames in a row open an incident. The person on duty gets a Telegram message with the picture and an "I'm on it" link; maintenance gets an email. If nobody answers in 5 minutes, it asks again. A message that fails to send is retried every minute. For `lens` and `covered`, Amazon Nova gives a second opinion (for example "Remove the cobweb").
4. The dashboard has a **fog report** for the last 7 nights: how long fog lasted each night, and for each camera its blind time by cause, how often it went blind and how quickly someone answered.
5. During the incident the phone uploads 10-second clips, starting just before the view went bad. When it clears, a cleaning job compares the video with the clear picture, measures how much haze was in the way, and removes it. It never pastes in pixels from the clear picture and never uses generative AI, so nobody can be erased or invented. Areas where nothing got through are striped as **not recoverable**. Each frame is labelled "ENHANCED - SEE ORIGINAL"; the originals are kept unchanged with SHA-256 fingerprints.

## Where AWS fits

```
Phone (camera page) ──frames, clips──▶ API Gateway (HTTP API) ──▶ Lambda "api" ──▶ DynamoDB (cameras, incidents)
        │                                                           │      └────▶ Bedrock, Amazon Nova 2 Lite (second opinion)
        └──clips by temporary link──────▶ S3 (private, 30-day expiry) │
                                                                    └──▶ SNS topic ──▶ email
Lambda "clean" ◀── started when an incident closes                        └──▶ Lambda "notify" ──▶ Telegram
Lambda "tick"  ◀── EventBridge Scheduler, every minute: silent cameras, repeat alerts, stuck videos
Amplify Hosting: the web pages.  CloudWatch: logs and an alarm on any function error.  SSM Parameter Store: secrets.
```

All four Lambdas share one container image (Python, OpenCV, ffmpeg), deployed with AWS SAM to Mumbai (`ap-south-1`).

## Test results (simulated fog and mist on public sample video)

| | Ours | Best alternative |
|---|---|---|
| Cause right (clear / mist / fog, 360 pictures) | 358 | 253 (trained classifier) |
| Picture accuracy, street scene, average PSNR of 4 conditions | 22.1 | 20.8 (PGL-Net) |
| Time per frame on a laptop | 14 ms | 730 ms (PGL-Net) |

PGL-Net does better in thick fog, and a person detector found more people in its output in heavy mist. These tests used simulated weather; real footage still has to confirm them.

## Run it on your computer

Needs Python 3.12. Nothing touches AWS: a stand-in (moto) plays the part of AWS, and alerts are printed in the terminal.

```bash
python3.12 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
.venv/bin/python dev.py
```

To run the real container image the same way, with each Lambda's memory and CPU, start Docker and run:

```bash
docker build --platform linux/arm64 --provenance=false -t saaf-nazar:test backend
```
```bash
.venv/bin/python tests/docker_check.py
```

**Connecting other cameras (not tested yet):** today Saaf Nazar is built for and tested on phones only, not on real CCTV hardware. The phone page uses the plain web requests below, so a camera or recorder that can send a JPEG should be able to do the same. That is the next step. Add one on the dashboard; its link holds its `id` and `key`. Send the key as the `x-key` header.

1. Once, on a clear day: `PUT /cameras/{id}/reference` with `{"picture": "<base64 JPEG>", "boxes": {"near": [x, y, w, h], "far": [x, y, w, h]}}`. The picture can be up to 640 pixels on each side, both even. Boxes are shares of it from 0 to 1: something close, something far.
2. Then `POST /cameras/{id}/frames` with a JPEG as the body and `content-type: image/jpeg`. The reply has `view` (clear, lens, fog, covered or too_dark), `near` and `far` (how much is still visible), `state`, `incident`, and `next`: how many seconds to wait before the next frame.

**Demo for judges:** the home page's "Look around the demo society" button opens a view-only society with three cameras playing real recordings (credits in `web/demo-credits.txt`). `tools/demo.py` makes it through the real API: it adds lens mist to one camera and fog to another, so the clean video can be checked against the clear picture. Footage is deleted after 30 days like all footage, so run it again before judging: `eval "$(aws configure export-credentials --format env)"; .venv/bin/python tools/demo.py run parking.mov night.mov <ApiUrl>`.

Open http://localhost:8000 and create a society. On its dashboard, add a camera and open its camera link. Use "Use a video file" to play a clip as the camera, and tick "Demo speed". A phone's camera needs HTTPS, so for a real phone use the deployed version.

## Deploy to AWS

Needs the AWS CLI, the AWS SAM CLI and Docker running. Use Mumbai (`ap-south-1`) and set a budget alert first.

1. **Telegram:** create a bot with @BotFather and add it to a group with the person on duty. Note the bot token and the group's chat ID.
2. **Secrets** (stored encrypted; never put them in the repo):
   ```bash
   aws ssm put-parameter --region ap-south-1 --name /saaf-nazar/admin-key --type SecureString --value "$(openssl rand -hex 24)"
   ```
   ```bash
   read -s "T?Paste bot token: "; echo; aws ssm put-parameter --region ap-south-1 --name /saaf-nazar/telegram-token --type SecureString --value "$T"; unset T
   ```
3. **Bedrock:** in the Bedrock console (Mumbai), check that Amazon Nova 2 Lite can be used. If not, alerts still work; they just skip the second opinion.
4. **Backend:**
   ```bash
   sam build && sam deploy --guided
   ```
   Answer: region `ap-south-1`, your email, the Telegram chat ID, leave SiteUrl empty for now. Answer `y` when it says `ApiFunction has no authentication`: our code checks a key on every request. Confirm both emails SNS sends you (alerts and system errors). Note the `ApiUrl` output.
5. **Pages:** in Amplify Hosting, connect the GitHub repo (it reads [amplify.yml](amplify.yml) by itself), and add the environment variable `API_URL` with the `ApiUrl` value. After changing a style or script, raise the `?v=` number in `web/*.html`, so browsers do not mix old and new files.
6. Run `sam deploy --guided` again with `SiteUrl` set to the Amplify address, so Telegram messages get an "Open" button.
7. Anyone can create a society on the home page (up to 8 cameras each). Each society then logs in with its own name and password, and adds and removes its own cameras.

## Limits, honestly

- All alerts go to one Telegram group and one email address, set when you deploy, whichever society they come from.
- A society cannot yet be deleted, and there is no "forgot password".
- Amazon Nova's second opinion is built in, but has not answered on our deployment yet: our new AWS account's Nova quota is still 0. Until it is raised, alerts go out with the rule's own answer.
- Frames sent to Nova may be processed outside India (only the global profile is available from Mumbai).
- The camera page must stay open on a plugged-in phone; live video goes straight from that phone to the viewer and is never stored; only frames and clips around incidents are.
- Cleaning handles the first 10 minutes of an incident and assumes the camera did not move.
- Plain scenes (bare asphalt, blank walls) give too little detail to measure; most of the view is then marked not recoverable.
- The clean video is an enhancement for a person to look at, not evidence. Always keep the original.
- Night infrared, rain and moving cameras are not handled.

## Credits

- Test clips (not in this repo): `vtest.avi` from the OpenCV samples; sample videos from Intel's IoT DevKit `sample-videos` (CC BY 4.0).
- Compared models (not in this repo): [PGL-Net](https://huggingface.co/klay11/PGL-Net) (Apache-2.0), [MicroDehazeNet](https://huggingface.co/Vive-k-kumar/micro-dehaze-net) (MIT), YOLOX person detector from the OpenCV model zoo (Apache-2.0).
- Fonts: Instrument Sans and Mukta (SIL Open Font License), via Google Fonts.
- AI used: Claude Code (Anthropic) to write the code; Amazon Nova 2 Lite on Amazon Bedrock inside the product, for the second opinion.
