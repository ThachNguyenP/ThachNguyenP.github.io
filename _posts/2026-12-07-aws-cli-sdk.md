---
layout: post
title:  "358. AWS cho backend developer (Bài 3: AWS CLI và SDK, gọi API AWS từ terminal và từ code)."
date:   2026-12-07 09:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, CLI, Python]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 3
---
[Bài trước]({{ site.baseurl }}/aws-tai-khoan-an-toan/) đã có tài khoản an toàn và một user quản trị trong IAM Identity Center. Bài này nối máy của bạn với tài khoản đó. Mọi thứ trên AWS, từ console tới Terraform, cuối cùng đều là **lệnh gọi API**; AWS CLI và SDK là hai cách gọi API mà backend developer dùng nhiều nhất. Cuối bài, todo API của chúng ta có một script backup dữ liệu lên S3, viết bằng boto3, không có access key nào trong code.

> **Trong bài này**
> - Bạn sẽ làm được: cài AWS CLI v2, đăng nhập bằng IAM Identity Center (không access key), dùng <mark>--query</mark> và <mark>--output</mark>, gọi S3 từ Python bằng boto3, xử lý lỗi, retry và phân trang.
> - Lab: 30 phút. Chi phí: gần như 0 (vài KB trên S3, nằm trong Free Tier), xoá ngay cuối bài.
> - Đề thi: DVA-C03 D1 (dùng SDK, xử lý lỗi, retry, phân trang), D2 (credential, không hard-code key). SAA-C03 D1 (credential tạm thời).

#### Console, CLI, SDK: cùng một API

Khi bạn bấm "Create bucket" trên console, trình duyệt gọi API <mark>CreateBucket</mark> của S3. AWS CLI gọi đúng API đó, SDK (boto3 cho Python, AWS SDK cho JavaScript, Java, Go, Ruby...) cũng vậy. Mỗi request được **ký** bằng credential (chuẩn Signature Version 4), AWS kiểm tra chữ ký để biết bạn là ai, rồi kiểm tra IAM để biết bạn được làm gì.

Hệ quả thực tế:

- Cái gì làm được trên console thì gần như cũng làm được bằng CLI và SDK, và ngược lại.
- Thông báo lỗi giống nhau ở mọi nơi: <mark>AccessDenied</mark>, <mark>NoSuchBucket</mark>, <mark>ThrottlingException</mark>.
- Mọi lệnh gọi API đều được CloudTrail ghi lại (bài 23), dù gọi từ đâu.

#### Credential đến từ đâu

CLI và SDK dùng chung một cách tìm credential, gọi là **credential provider chain**: thử lần lượt từng nguồn, dừng ở nguồn đầu tiên tìm thấy.

![Thứ tự tìm credential: tham số và biến môi trường, file ~/.aws, container, instance profile]({{ site.baseurl }}/assets/images/post_358/credential-chain.svg)

Sơ đồ đã rút gọn (danh sách đầy đủ có thêm vài nguồn ít gặp), nhưng đủ cho công việc và đề thi:

1. **Tham số và biến môi trường**: <mark>--profile</mark>, <mark>AWS_PROFILE</mark>, hoặc bộ <mark>AWS_ACCESS_KEY_ID</mark>, <mark>AWS_SECRET_ACCESS_KEY</mark>, <mark>AWS_SESSION_TOKEN</mark>.
2. **File cấu hình** <mark>~/.aws/config</mark> và <mark>~/.aws/credentials</mark>: profile SSO, profile assume role, hoặc access key.
3. **Credential của container**: task ECS được gắn role (bài 25).
4. **Instance profile**: EC2 được gắn role, credential lấy từ metadata của máy (bài 8).

Điểm mấu chốt: **code không bao giờ cần chứa key**. Cùng một dòng <mark>boto3.client("s3")</mark> chạy trên laptop sẽ dùng profile SSO của bạn, chạy trên EC2 hay ECS sẽ dùng role gắn vào máy hoặc task. Đề DVA rất hay hỏi "cách an toàn nhất để ứng dụng trên EC2 gọi S3" và đáp án luôn là role, không phải key trong code hay biến môi trường.

#### Lab phần 1: cài và đăng nhập CLI

**Cài AWS CLI v2** (v1 đã cũ, đừng cài bằng pip):

macOS:

```bash
curl "https://awscli.amazonaws.com/AWSCLIV2.pkg" -o "AWSCLIV2.pkg"
sudo installer -pkg AWSCLIV2.pkg -target /
```

Ubuntu (x86_64; máy ARM thay <mark>x86_64</mark> bằng <mark>aarch64</mark>):

```bash
curl "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o "awscliv2.zip"
unzip awscliv2.zip
sudo ./aws/install
```

Windows tải file <mark>AWSCLIV2.msi</mark> từ trang tài liệu AWS CLI và cài như phần mềm thường. Kiểm tra:

```bash
aws --version
```

```
aws-cli/2.x.x Python/3.x.x ...
```

**Đăng nhập bằng IAM Identity Center.** Cần access portal URL đã lưu ở bài 2:

```bash
aws configure sso
```

CLI hỏi lần lượt, trả lời như sau (phần trong ngoặc vuông là mặc định, Enter để giữ):

```
SSO session name (Recommended): thach-sso
SSO start URL [None]: https://d-xxxxxxxxxx.awsapps.com/start
SSO region [None]: ap-southeast-1
SSO registration scopes [sso:account:access]:
```

Trình duyệt mở ra, bạn đăng nhập user <mark>thach</mark> và bấm cho phép. Quay lại terminal, CLI tự chọn tài khoản và role nếu chỉ có một, rồi hỏi tiếp:

```
Default client Region [None]: ap-southeast-1
CLI default output format (json if not specified) [None]: json
Profile name [AdministratorAccess-111122223333]: admin
```

CLI ghi kết quả vào <mark>~/.aws/config</mark>, mở ra sẽ thấy:

```ini
[profile admin]
sso_session = thach-sso
sso_account_id = 111122223333
sso_role_name = AdministratorAccess
region = ap-southeast-1
output = json

[sso-session thach-sso]
sso_start_url = https://d-xxxxxxxxxx.awsapps.com/start
sso_region = ap-southeast-1
sso_registration_scopes = sso:account:access
```

Không có access key nào trong file. CLI giữ một token đăng nhập có hạn, hết hạn thì chạy <mark>aws sso login --profile admin</mark> để đăng nhập lại.

Đặt profile mặc định cho phiên terminal hiện tại, rồi hỏi AWS "tôi là ai":

```bash
export AWS_PROFILE=admin
aws sts get-caller-identity
```

```json
{
    "UserId": "AROAXXXXXXXXXXXXXXXXX:thach",
    "Account": "111122223333",
    "Arn": "arn:aws:sts::111122223333:assumed-role/AWSReservedSSO_AdministratorAccess_xxxxxxxxxxxx/thach"
}
```

<mark>assumed-role</mark> trong ARN cho thấy bạn đang dùng credential tạm của một role, đúng như mong muốn. Đây là lệnh đầu tiên nên chạy mỗi khi nghi ngờ "mình đang dùng tài khoản nào, quyền gì". Nó không cần quyền IAM nào nên không bao giờ bị từ chối vì thiếu quyền.

<mark>aws configure list</mark> cho biết CLI đang lấy credential và region từ nguồn nào, rất tiện khi debug credential chain.

#### Lab phần 2: --query và --output

Lệnh CLI trả JSON. Hai tham số giúp lọc và trình bày:

- <mark>--output</mark>: <mark>json</mark> (mặc định), <mark>table</mark> (dễ đọc), <mark>text</mark> (dễ đưa vào biến shell), <mark>yaml</mark>.
- <mark>--query</mark>: biểu thức **JMESPath** chạy trên JSON trả về, phía máy bạn.

```bash
aws ec2 describe-availability-zones \
  --query "AvailabilityZones[].[ZoneName,ZoneId,State]" --output table
```

```
-----------------------------------------------
|          DescribeAvailabilityZones          |
+-----------------+-------------+-------------+
|  ap-southeast-1a|  apse1-az1  |  available  |
|  ap-southeast-1b|  apse1-az2  |  available  |
|  ap-southeast-1c|  apse1-az3  |  available  |
+-----------------+-------------+-------------+
```

Cột <mark>ZoneId</mark> có thể khác trên tài khoản của bạn: AWS xáo trộn ánh xạ giữa tên AZ (<mark>1a</mark>) và AZ vật lý (<mark>apse1-az1</mark>) theo từng tài khoản, để không phải ai cũng dồn vào "1a". Khi hai tài khoản cần đặt tài nguyên vào cùng một AZ vật lý, so sánh bằng <mark>ZoneId</mark>.

<mark>--output text</mark> cộng <mark>--query</mark> là cách lấy một giá trị vào biến shell, ta sẽ dùng suốt series:

```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
echo $ACCOUNT_ID
```

#### Lab phần 3: tạo bucket và đưa file lên bằng CLI

Tên bucket S3 phải **duy nhất trên toàn thế giới**, nên ta ghép thêm account ID và Region:

```bash
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
aws s3 mb s3://$BUCKET --region ap-southeast-1
aws s3api put-bucket-tagging --bucket $BUCKET \
  --tagging 'TagSet=[{Key=Project,Value=aws-lab}]'
```

```
make_bucket: todo-backup-111122223333-ap-southeast-1
```

Tạo một file dữ liệu giống file của todo API và đưa lên:

```bash
echo '[{"id": 1, "title": "Học AWS CLI", "created_at": 1765080000}]' > todos.json
aws s3 cp todos.json s3://$BUCKET/backups/todos-manual.json
aws s3 ls s3://$BUCKET/backups/
```

```
upload: ./todos.json to s3://todo-backup-111122223333-ap-southeast-1/backups/todos-manual.json
2026-12-07 13:55:50         64 todos-manual.json
```

CLI có hai nhóm lệnh cho S3: <mark>aws s3</mark> là lệnh cấp cao, tiện như <mark>cp</mark>, <mark>ls</mark>, <mark>sync</mark>; <mark>aws s3api</mark> ánh xạ một-một với từng API, dùng khi cần tham số chi tiết:

```bash
aws s3api list-objects-v2 --bucket $BUCKET --prefix backups/ \
  --query "Contents[].{Key: Key, Size: Size}" --output table
```

```
-----------------------------------------
|             ListObjectsV2             |
+-------------------------------+-------+
|              Key              | Size  |
+-------------------------------+-------+
|  backups/todos-manual.json    |  64   |
+-------------------------------+-------+
```

#### Lab phần 4: backup từ code bằng boto3

Đây là việc thật của backend: một script chạy hằng đêm (bằng cron hôm nay, bằng EventBridge ở bài 31) để backup dữ liệu của todo API lên S3.

Tạo môi trường Python và cài boto3 (Python 3.10 trở lên):

```bash
mkdir -p ~/todo && cd ~/todo
python3 -m venv .venv
. .venv/bin/activate
pip install boto3
[ -f todos.json ] || echo '[{"id": 1, "title": "Học boto3", "created_at": 1765080000}]' > todos.json
```

Nếu đã làm series DevOps, thư mục <mark>~/todo</mark> đã có <mark>app.py</mark> và <mark>todos.json</mark> thật; dòng cuối chỉ tạo file mẫu khi chưa có, không ghi đè dữ liệu của bạn.

Lưu file <mark>backup_todos.py</mark>:

```python
#!/usr/bin/env python3
"""Backup file todos.json của todo API lên S3, và liệt kê các bản backup."""
import datetime
import os
import sys

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

BUCKET = os.environ["BACKUP_BUCKET"]
DATA_FILE = os.environ.get("DATA_FILE", "todos.json")

# Không có access key nào trong code: boto3 tự tìm credential theo chuỗi mặc định.
# retries "standard": tự thử lại khi bị throttle hoặc lỗi mạng, có backoff.
s3 = boto3.client("s3", config=Config(retries={"max_attempts": 5, "mode": "standard"}))


def backup():
    key = f"backups/todos-{datetime.datetime.now(datetime.timezone.utc):%Y%m%d-%H%M%S}.json"
    with open(DATA_FILE, "rb") as f:
        s3.put_object(Bucket=BUCKET, Key=key, Body=f, ContentType="application/json")
    print(f"Đã backup {DATA_FILE} lên s3://{BUCKET}/{key}")


def list_backups():
    # Một lần gọi list_objects_v2 trả tối đa 1000 object, paginator tự gọi tiếp.
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=BUCKET, Prefix="backups/"):
        for obj in page.get("Contents", []):
            print(f"{obj['LastModified']:%Y-%m-%d %H:%M}  {obj['Size']:>6}  {obj['Key']}")


if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["list"]:
            list_backups()
        else:
            backup()
    except ClientError as e:
        err = e.response["Error"]
        print(f"AWS trả lỗi {err['Code']}: {err['Message']}", file=sys.stderr)
        sys.exit(1)
```

Chạy:

```bash
export BACKUP_BUCKET=$BUCKET
python backup_todos.py
python backup_todos.py list
```

```
Đã backup todos.json lên s3://todo-backup-111122223333-ap-southeast-1/backups/todos-20261207-065600.json
2026-12-07 06:56      64  backups/todos-20261207-065600.json
2026-12-07 06:55      64  backups/todos-manual.json
```

Thử đường lỗi, trỏ vào một bucket không tồn tại:

```bash
BACKUP_BUCKET=bucket-khong-ton-tai-xyz-123 python backup_todos.py; echo "exit=$?"
```

```
AWS trả lỗi NoSuchBucket: The specified bucket does not exist
exit=1
```

Ba điều trong script này là kiến thức thi DVA, và cũng là thói quen tốt khi viết code gọi AWS:

- **Lỗi từ AWS** đến dưới dạng <mark>ClientError</mark>, mã lỗi nằm ở <mark>e.response["Error"]["Code"]</mark>. Bắt theo mã lỗi cụ thể thay vì bắt mọi exception.
- **Retry có backoff**: lỗi tạm thời (throttle, 5xx, mạng chập chờn) nên được thử lại với thời gian chờ tăng dần (exponential backoff), có thêm chút ngẫu nhiên (jitter). SDK đã làm sẵn; chế độ <mark>standard</mark> là lựa chọn mặc định tốt, <mark>adaptive</mark> thêm cơ chế tự giảm tốc phía client. Đừng tự viết vòng lặp retry bọc ngoài SDK, sẽ nhân số lần thử lên.
- **Phân trang**: API liệt kê trả kết quả theo trang (S3 tối đa 1000 object một lần). Quên phân trang là bug kinh điển: code chạy đúng lúc dev với 10 object, lên production với 5000 object thì chỉ thấy 1000.

Muốn đặt lịch chạy, thêm vào crontab của server (<mark>crontab -e</mark>):

```
0 2 * * * cd /home/ubuntu/todo && BACKUP_BUCKET=todo-backup-111122223333-ap-southeast-1 .venv/bin/python backup_todos.py >> backup.log 2>&1
```

Trên laptop, script chạy bằng profile SSO của bạn. Khi todo API lên EC2 ở bài 8, đúng file này chạy bằng role gắn vào máy, không sửa dòng nào.

#### Dọn tài nguyên

```bash
aws s3 rm s3://$BUCKET --recursive
aws s3 rb s3://$BUCKET
aws s3 ls | grep todo-backup || echo "Đã xoá xong"
```

<mark>rb</mark> chỉ xoá được bucket rỗng, nên phải <mark>rm --recursive</mark> trước (hoặc <mark>aws s3 rb --force</mark> làm cả hai việc). Giữ lại file <mark>backup_todos.py</mark>, bài 5 và bài 14 còn dùng.

#### Lỗi hay gặp

- **<mark>Unable to locate credentials</mark>**: không nguồn nào trong chain có credential. Kiểm tra <mark>echo $AWS_PROFILE</mark> và <mark>aws configure list</mark>.
- **<mark>Token has expired and refresh failed</mark>** hoặc lỗi tương tự: phiên SSO hết hạn, chạy <mark>aws sso login</mark>.
- **Lệnh chạy nhưng không thấy tài nguyên**: sai Region. CLI dùng region của profile, có thể ghi đè bằng <mark>--region</mark>.
- **Biến môi trường cũ ghi đè profile**: một <mark>AWS_ACCESS_KEY_ID</mark> còn sót trong shell đứng trước file cấu hình trong chain. <mark>env | grep AWS_</mark> để kiểm tra.
- **<mark>BucketAlreadyExists</mark>**: tên bucket đã có người dùng ở đâu đó trên thế giới. Thêm account ID vào tên như trên.
- Muốn xem CLI thực sự gửi request gì: thêm <mark>--debug</mark>.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Ứng dụng trên EC2/ECS/Lambda cần gọi service AWS, cách an toàn nhất | Gắn IAM role, SDK tự lấy credential tạm. Không hard-code key, không để key trong biến môi trường |
| Developer cần credential cho CLI trên laptop, không muốn key dài hạn | IAM Identity Center + <mark>aws configure sso</mark> |
| Lỗi <mark>ThrottlingException</mark>, <mark>ProvisionedThroughputExceeded</mark> | Retry với exponential backoff và jitter (SDK đã có sẵn), giảm tốc độ gọi |
| API chỉ trả 1000 kết quả trong khi có nhiều hơn | Phân trang (paginator, <mark>NextToken</mark>/<mark>ContinuationToken</mark>) |
| Lọc kết quả lệnh CLI | <mark>--query</mark> (JMESPath, lọc phía client); một số lệnh có <mark>--filters</mark> (lọc phía server) |
| Kiểm tra có đủ quyền chạy lệnh EC2 mà không tạo tài nguyên thật | <mark>--dry-run</mark> |

#### Câu hỏi ôn tập

**1.** Một ứng dụng chạy trên EC2 cần đọc object trong S3. Cách cấp credential nào được AWS khuyến nghị?

- A. Tạo IAM user, đặt access key trong file cấu hình của ứng dụng
- B. Đặt access key vào biến môi trường của EC2
- C. Gắn IAM role vào instance (instance profile) có quyền đọc bucket đó
- D. Dùng credential của root user

<details markdown="1">
<summary>Đáp án</summary>

**C.** SDK tự lấy credential tạm từ instance profile, tự làm mới trước khi hết hạn. A và B đều là key dài hạn nằm trên máy, D thì không bao giờ.
</details>

**2.** Một hàm thỉnh thoảng nhận lỗi <mark>ThrottlingException</mark> khi gọi API AWS vào giờ cao điểm. Cách xử lý phù hợp nhất?

- A. Bắt lỗi và thử lại ngay lập tức trong vòng lặp vô hạn
- B. Thử lại với exponential backoff và jitter
- C. Chuyển sang Region khác
- D. Bỏ qua lỗi

<details markdown="1">
<summary>Đáp án</summary>

**B.** Thử lại ngay (A) càng làm tăng tải và tiếp tục bị throttle. Backoff giãn dần thời gian chờ, jitter tránh nhiều client cùng thử lại một lúc.
</details>

**3.** Script liệt kê object trong một bucket có 25.000 object, nhưng chỉ in ra 1.000. Nguyên nhân?

- A. Bucket bị giới hạn 1.000 object
- B. Script không xử lý phân trang của API ListObjectsV2
- C. Thiếu quyền <mark>s3:ListBucket</mark>
- D. Sai Region

<details markdown="1">
<summary>Đáp án</summary>

**B.** Mỗi lần gọi trả tối đa 1.000 key kèm token để lấy trang tiếp. Thiếu quyền (C) thì sẽ báo AccessDenied chứ không trả một phần.
</details>

**4.** Trên laptop có cả profile <mark>admin</mark> trong <mark>~/.aws/config</mark> và biến <mark>AWS_ACCESS_KEY_ID</mark>, <mark>AWS_SECRET_ACCESS_KEY</mark> từ một lần thử nghiệm cũ. Chạy <mark>aws s3 ls</mark> không có <mark>--profile</mark> và không đặt <mark>AWS_PROFILE</mark>, CLI dùng credential nào?

- A. Profile admin
- B. Biến môi trường
- C. Instance profile
- D. CLI báo lỗi vì có hai nguồn

<details markdown="1">
<summary>Đáp án</summary>

**B.** Biến môi trường đứng trước file cấu hình trong credential provider chain. Đây là nguyên nhân của nhiều lần "sao tôi lại đang ở tài khoản khác".
</details>

#### Tóm tắt

- Console, CLI, SDK đều gọi cùng một API, ký bằng credential, kiểm tra bằng IAM.
- Credential provider chain: tham số và biến môi trường, file <mark>~/.aws</mark>, container, instance profile. Code không chứa key.
- Trên máy dev dùng <mark>aws configure sso</mark>; <mark>aws sts get-caller-identity</mark> để biết mình là ai.
- Code gọi AWS: bắt <mark>ClientError</mark> theo mã lỗi, để SDK retry có backoff, luôn xử lý phân trang.
- Bài tiếp theo: IAM căn bản, viết policy cho đúng quyền script backup cần, không hơn.
