---
layout: post
title:  "242. AWS cho backend developer (Bài 8: EC2 – chạy todo API trên máy chủ ảo)."
date:   2026-11-30 06:00:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 8
---
[Bài trước]({{ site.baseurl }}/aws-services-part-33/) tạo <mark>todo-app-sg</mark>, chỉ mở cổng 8000 cho IP của bạn. Mạng và tường lửa đã sẵn sàng, giờ đến lúc có một cái máy thật để chạy todo API: **EC2 instance**. Đây là bài đầu tiên của series tạo tài nguyên **tính tiền theo giờ**, nên đọc kỹ phần chi phí và phần dọn tài nguyên trước khi bắt tay vào lab.

> **Trong bài này**
> - Bạn sẽ làm được: tạo IAM role cho máy, chạy một EC2 instance tự cài todo API bằng user data, vào máy bằng Session Manager mà không cần SSH key hay mở cổng 22, gọi API từ laptop, cho app backup lên S3 bằng role của máy; làm bằng console trước rồi bằng CLI.
> - Lab: 30 phút với console, thêm 20 phút nếu làm cả cách CLI. Chi phí: khoảng **0,02 USD cho mỗi giờ máy chạy** (t3.micro, một IPv4 công khai, ổ 8 GiB). Làm xong trong một buổi thì tốn vài cent, nhưng **phải dọn** ở cuối bài này hoặc cuối bài 9.
> - Đề thi: CLF-C02 D3 (EC2, kiểu mua), SAA-C03 D2 (chọn loại máy, EBS), D4 (tối ưu chi phí), DVA-C03 D1 (role cho ứng dụng, user data).

#### Là gì và giải quyết vấn đề gì

<mark>EC2</mark> (Elastic Compute Cloud) cho bạn thuê **máy chủ ảo** tính tiền theo giây. Về bản chất nó giống VPS bạn từng dùng: có hệ điều hành, có quyền root, cài gì tuỳ ý. Khác biệt là nó nằm trong hệ sinh thái AWS: tạo trong vài chục giây, đặt vào VPC và subnet bạn chọn, gắn Security Group, nhận quyền gọi S3 qua IAM role thay vì access key, nhân bản từ một ảnh đĩa, và xoá khi không cần.

Bạn dùng EC2 khi cần toàn quyền với môi trường chạy. Khi không cần (chạy container, chạy hàm theo sự kiện), các dịch vụ ở tầng cao hơn như ECS Fargate hay Lambda bớt cho bạn việc vá hệ điều hành; series sẽ đi tới đó ở các phần sau.

![Sơ đồ lab: laptop gọi cổng 8000 của máy todo-ec2 trong public subnet của todo-vpc; máy chạy todo API bằng systemd, có instance profile todo-ec2-role, backup lên S3, được quản trị qua Session Manager]({{ site.baseurl }}/assets/images/post_242/ec2-lab.svg)

#### Khái niệm cần nhớ

- **AMI** (Amazon Machine Image): ảnh đĩa dùng để tạo máy, gồm hệ điều hành và phần mềm cài sẵn. Lab dùng Ubuntu Server 26.04 LTS do Canonical phát hành. Từ một máy đang chạy bạn có thể tạo AMI riêng để nhân bản.
- **Instance type**: cấu hình máy. Tên <mark>t3.micro</mark> đọc là họ <mark>t</mark>, thế hệ <mark>3</mark>, cỡ <mark>micro</mark> (2 vCPU, 1 GiB RAM). Họ <mark>m</mark> đa dụng, <mark>c</mark> nhiều CPU, <mark>r</mark> nhiều RAM, <mark>g</mark>/<mark>p</mark> có GPU; chữ <mark>g</mark> sau số thế hệ (<mark>t4g</mark>, <mark>m7g</mark>) là chip Graviton (ARM), thường rẻ hơn cho cùng hiệu năng.
- **Họ t là loại "burstable"**: máy chỉ được dùng một phần CPU (baseline), phần còn lại phải tiêu **CPU credit** tích luỹ lúc rảnh. Chế độ <mark>Standard</mark> hết credit thì máy chậm lại, không tốn thêm tiền. Chế độ <mark>Unlimited</mark> (mặc định của t3 trên console) cho chạy vượt và **tính thêm tiền** phần vượt. Lab chọn Standard.
- **EBS volume**: ổ đĩa mạng gắn vào máy. Ổ gốc (root volume) chứa hệ điều hành và dữ liệu của app; mặc định bị **xoá cùng máy khi terminate**. **Instance store** là ổ gắn trực tiếp trên máy vật lý, nhanh nhưng **mất dữ liệu khi máy dừng**; t3 không có loại này.
- **User data**: script chạy **một lần, bằng root, ở lần khởi động đầu tiên** (do cloud-init thực hiện). Đây là cách đơn giản nhất để máy tự cài app, không cần ai đăng nhập vào.
- **Instance profile**: "vỏ" bọc IAM role để gắn vào EC2. Code trên máy (boto3, AWS CLI) tự lấy credential tạm của role qua **Instance Metadata Service** (IMDS) ở địa chỉ <mark>169.254.169.254</mark>. Không còn access key nào nằm trên máy.
- **IMDSv2**: phiên bản IMDS bắt buộc lấy token bằng một request <mark>PUT</mark> trước. Nó chặn kiểu tấn công SSRF lừa app gọi tới <mark>169.254.169.254</mark> để đánh cắp credential. Luôn bật chế độ bắt buộc (<mark>HttpTokens=required</mark>).
- **Session Manager** (thuộc AWS Systems Manager, viết tắt SSM): mở shell vào máy qua trình duyệt hoặc CLI. Agent trên máy tự kết nối **ra** AWS, nên không cần SSH key, không mở cổng 22, mọi phiên được ghi lại theo IAM user.
- **Vòng đời**: <mark>stop</mark> tắt máy, ngừng tiền compute, giữ ổ EBS (vẫn tính tiền ổ); <mark>start</mark> chạy lại, thường trên máy vật lý khác. <mark>reboot</mark> khởi động lại tại chỗ. <mark>terminate</mark> xoá hẳn máy, không lấy lại được.
- **Kiểu mua**: **On-Demand** trả theo giây, không cam kết; **Savings Plans / Reserved Instances** cam kết 1 hoặc 3 năm để giảm giá mạnh; **Spot** dùng công suất thừa, rẻ nhất nhưng AWS có thể thu hồi với 2 phút báo trước.

#### Khi nào dùng, khi nào không

| Nhu cầu | EC2 | Thay thế |
|---|---|---|
| Cần root, cài phần mềm tuỳ ý, ứng dụng cũ | Hợp | |
| Tải ổn định, chạy 24/7 | Hợp, kèm Savings Plans | |
| Chạy container | Được, nhưng phải tự quản lý máy | ECS Fargate (bài 25) |
| Việc ngắn, chạy theo sự kiện | Thừa | Lambda |
| Việc chịu được gián đoạn (batch, CI) | Hợp, dùng Spot | AWS Batch |
| Không muốn vá hệ điều hành | Không hợp | Dịch vụ managed |

#### Chi phí

EC2 tính tiền **theo giây khi máy ở trạng thái running** (tối thiểu 60 giây với Linux), đơn giá theo loại máy, Region và hệ điều hành. Trong lab, form tạo máy hiện giá **On-Demand Linux của t3.micro ở Singapore là 0,0132 USD mỗi giờ**. Cộng thêm:

- **IPv4 công khai**: tính theo giờ cho mỗi địa chỉ, kể cả IP tự cấp (bài 9 nói kỹ).
- **Ổ EBS**: tính theo GiB cấp phát mỗi tháng, **kể cả khi máy đã stop**. Ổ 8 GiB gp3 của lab chưa tới 1 USD một tháng.
- **Dữ liệu ra Internet**: vài request curl của lab không đáng kể.

Tài khoản ở Free plan có t3.micro trong danh sách "Free tier eligible" và mọi khoản trên trừ vào credit. Xem đơn giá mới nhất ở [trang giá EC2](https://aws.amazon.com/ec2/pricing/on-demand/).

#### Lab: todo API trên EC2

Mục tiêu: một máy <mark>t3.micro</mark> trong public subnet <mark>todo-subnet-public1-ap-southeast-1a</mark> của bài 6, mang <mark>todo-app-sg</mark> của bài 7, tự cài todo API khi khởi động, nhận role <mark>todo-ec2-role</mark> để backup lên S3. Laptop của bạn gọi thẳng cổng 8000.

Đặt app ở public subnet là cách đơn giản để bắt đầu. Hệ thống thật đặt máy ở private subnet sau một load balancer; bài 10 sẽ chuyển sang kiến trúc đó.

Như bài 6 và 7, có hai cách. **Chỉ làm một cách**: hai role cùng tên <mark>todo-ec2-role</mark> không thể cùng tồn tại, và hai máy cùng tên <mark>todo-ec2</mark> làm lệnh tra ID ở bước chung trả về sai máy. Muốn làm cả hai thì làm xong một cách, dọn (phần cuối bài), rồi làm cách kia.

##### Chuẩn bị chung: code của app, bucket và file user data

Bước này làm trên laptop, dùng cho cả hai cách.

**Code của app.** Nếu đã làm series DevOps từ số 0, bạn có sẵn <mark>~/todo/app.py</mark>. Chưa có thì tạo theo khung dưới. Cần thêm <mark>~/todo/backup_todos.py</mark> của bài 3.

<details markdown="1">
<summary>~/todo/app.py (todo API, chỉ dùng thư viện chuẩn của Python)</summary>

```python
#!/usr/bin/env python3
"""Todo app nhỏ cho series DevOps từ số 0. Chỉ dùng thư viện chuẩn của Python."""
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("HOST", "127.0.0.1")
PORT = int(os.environ.get("PORT", "8000"))
DATA_FILE = os.environ.get("DATA_FILE", "todos.json")


def load():
    try:
        with open(DATA_FILE) as f:
            return json.load(f)
    except FileNotFoundError:
        return []


def save(todos):
    tmp = DATA_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(todos, f, ensure_ascii=False)
    os.replace(tmp, DATA_FILE)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def send_json(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"status": "ok"})
        elif self.path == "/todos":
            self.send_json(200, load())
        else:
            self.send_json(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/todos":
            return self.send_json(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length", 0))
        try:
            title = json.loads(self.rfile.read(length))["title"]
        except (ValueError, KeyError, TypeError):
            return self.send_json(400, {"error": 'body phải là JSON {"title": "..."}'})
        todos = load()
        todo = {"id": len(todos) + 1, "title": title, "created_at": int(time.time())}
        todos.append(todo)
        save(todos)
        self.send_json(201, todo)

    def log_message(self, fmt, *args):
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    print(f"todo app listening on {HOST}:{PORT}, data file: {DATA_FILE}", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
```
</details>

**Bucket backup.** Phần dọn của bài 3 và bài 5 đã xoá bucket; lệnh dưới tạo lại nếu chưa có. File policy <mark>todo-backup-policy.json</mark> của bài 4 phải chứa account ID thật (bài 5 đã thay); lệnh cuối in số dòng có account ID, phải khác 0.

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
aws s3api head-bucket --bucket $BUCKET 2>/dev/null || {
  aws s3 mb s3://$BUCKET
  aws s3api put-bucket-tagging --bucket $BUCKET --tagging 'TagSet=[{Key=Project,Value=aws-lab}]'
}
grep -c "$ACCOUNT_ID" ~/aws-lab/iam/todo-backup-policy.json
```

**File user data.** Script dưới ghép code của app vào một file <mark>user-data.sh</mark>. Khi máy khởi động lần đầu, file đó cài boto3, tạo user hệ thống <mark>todo</mark> (không đăng nhập được), chép app vào <mark>/opt/todo</mark>, ghi cấu hình vào <mark>/etc/todo.env</mark> và chạy app thành service systemd, giống hệt cách bạn đã làm tay ở series DevOps.

```bash
mkdir -p ~/aws-lab/ec2 && cd ~/aws-lab/ec2
cat > make-user-data.sh <<'SCRIPT'
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
BUCKET="todo-backup-$ACCOUNT_ID-ap-southeast-1"
{
cat <<'EOF'
#!/bin/bash
# Chạy MỘT lần, bằng root, khi máy khởi động lần đầu.
set -euxo pipefail
apt-get update
apt-get install -y python3-boto3
useradd --system --home-dir /var/lib/todo --create-home --shell /usr/sbin/nologin todo
mkdir -p /opt/todo
EOF
echo "cat > /opt/todo/app.py <<'PY'"; cat ~/todo/app.py; echo "PY"
echo "cat > /opt/todo/backup_todos.py <<'PY'"; cat ~/todo/backup_todos.py; echo "PY"
cat <<EOF
cat > /etc/todo.env <<'ENV'
HOST=0.0.0.0
PORT=8000
DATA_FILE=/var/lib/todo/todos.json
BACKUP_BUCKET=$BUCKET
AWS_DEFAULT_REGION=ap-southeast-1
ENV
cat > /etc/systemd/system/todo.service <<'UNIT'
[Unit]
Description=todo API
After=network-online.target
Wants=network-online.target

[Service]
User=todo
EnvironmentFile=/etc/todo.env
ExecStart=/usr/bin/python3 /opt/todo/app.py
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now todo
EOF
} > user-data.sh
SCRIPT
bash make-user-data.sh
wc -c user-data.sh
```

```
    4628 user-data.sh
```

Vài điểm đáng chú ý:

- <mark>HOST=0.0.0.0</mark>: app mặc định chỉ nghe <mark>127.0.0.1</mark>, từ ngoài máy không gọi được. Trên server phải nghe mọi interface; Security Group lo phần chặn.
- <mark>set -euxo pipefail</mark>: dừng ở lệnh lỗi đầu tiên và in từng lệnh ra log, rất có ích khi gỡ lỗi user data.
- Ubuntu cài boto3 bằng gói <mark>python3-boto3</mark> của hệ điều hành, không cần venv hay pip trên server.
- User data giới hạn **16 KB**. App lớn hơn thì user data chỉ nên tải code từ S3 hay kéo container image về, không nhét code vào.

##### Cách 1: Console

Đăng nhập console qua AWS access portal, chọn Region **Asia Pacific (Singapore)**.

**Bước 1: IAM role cho máy.** Gõ **IAM** vào ô tìm kiếm → **Roles** → **Create role**. **Trusted entity type** chọn <mark>AWS service</mark>, **Service or use case** chọn <mark>EC2</mark>, **Use case** chọn <mark>EC2</mark>. Lựa chọn này sinh trust policy cho phép dịch vụ EC2 assume role.

![Create role: trusted entity là AWS service, use case EC2]({{ site.baseurl }}/assets/images/post_242/console-01-role-trust.jpg)

Bấm **Next**. Ở **Add permissions** gõ <mark>AmazonSSMManagedInstanceCore</mark>, tick policy đó. Đây là managed policy của AWS cho phép agent SSM trên máy kết nối với Systems Manager; thiếu nó thì Session Manager không vào được máy.

![Add permissions: tick AmazonSSMManagedInstanceCore]({{ site.baseurl }}/assets/images/post_242/console-02-role-policy.jpg)

Bấm **Next**. **Role name** gõ <mark>todo-ec2-role</mark>. Kéo xuống xem lại trust policy: <mark>Principal</mark> là <mark>ec2.amazonaws.com</mark>, đúng như bài 5 giải thích. Thêm tag <mark>Project</mark> = <mark>aws-lab</mark>, bấm **Create role**.

![Bước review: trust policy cho ec2.amazonaws.com và policy AmazonSSMManagedInstanceCore]({{ site.baseurl }}/assets/images/post_242/console-03-role-review.jpg)

Giờ thêm quyền backup. Mở role <mark>todo-ec2-role</mark> vừa tạo → **Add permissions** → **Create inline policy** → chọn tab **JSON**, xoá nội dung mẫu, dán nội dung file <mark>~/aws-lab/iam/todo-backup-policy.json</mark> → **Next** → **Policy name** gõ <mark>todo-backup</mark> → **Create policy**.

Khi trusted entity là EC2, console tự tạo kèm một **instance profile** cùng tên với role, nên bước sau chọn được ngay.

**Bước 2: tên, AMI, loại máy.** Gõ **EC2** vào ô tìm kiếm → **Instances** → **Launch instances**.

- **Name and tags**: **Name** gõ <mark>todo-ec2</mark>. Bấm **Add additional tags**, thêm <mark>Project</mark> = <mark>aws-lab</mark>, ở **Resource types** chọn cả <mark>Instances</mark> và <mark>Volumes</mark> để ổ đĩa cũng mang tag.
- **Application and OS Images**: tab **Quick Start** chọn **Ubuntu**, AMI <mark>Ubuntu Server 26.04 LTS (HVM), SSD Volume Type</mark>, **Architecture** <mark>64-bit (x86)</mark>.

![Chọn AMI Ubuntu Server 26.04 LTS, 64-bit x86]({{ site.baseurl }}/assets/images/post_242/console-04-ami.jpg)

- **Instance type**: <mark>t3.micro</mark>. Ô này hiện luôn giá On-Demand theo giờ.
- **Key pair**: chọn <mark>Proceed without a key pair (Not recommended)</mark>. Console gắn nhãn "không khuyến nghị" vì nó nghĩ bạn sẽ SSH; ta vào máy bằng Session Manager nên không cần key.

![Instance type t3.micro kèm giá theo giờ; key pair: Proceed without a key pair]({{ site.baseurl }}/assets/images/post_242/console-05-type-key.jpg)

**Bước 3: mạng. Đây là chỗ dễ sai nhất.** Phần **Network settings** mặc định chọn **default VPC** và đề xuất tạo Security Group <mark>launch-wizard-1</mark> mở SSH cho <mark>0.0.0.0/0</mark> (Anywhere):

![Network settings mặc định: default VPC, tạo security group launch-wizard-1 cho phép SSH từ Anywhere 0.0.0.0/0]({{ site.baseurl }}/assets/images/post_242/console-06-network-default.jpg)

Bấm **Edit** ở góc phải và đổi hết:

- **VPC**: <mark>todo-vpc</mark>.
- **Subnet**: <mark>todo-subnet-public1-ap-southeast-1a</mark>.
- **Auto-assign public IP**: <mark>Enable</mark> (bước chung của bài 6 đã bật sẵn cho public subnet).
- **Firewall (security groups)**: <mark>Select existing security group</mark>, chọn <mark>todo-app-sg</mark>.

![Network settings sau khi sửa: todo-vpc, public subnet ở ap-southeast-1a, auto-assign public IP Enable, security group todo-app-sg]({{ site.baseurl }}/assets/images/post_242/console-07-network.jpg)

**Bước 4: ổ đĩa.** **Configure storage** để mặc định: 8 GiB <mark>gp3</mark>, đủ cho Ubuntu và app. Dòng chữ <mark>Not encrypted</mark> cho biết ổ không mã hoá; hệ thống thật nên bật **EBS encryption** mặc định cho cả Region (EC2 console, phần **Data protection and security** trong cài đặt tài khoản), lab giữ nguyên.

![Configure storage: 1 ổ 8 GiB gp3, 3000 IOPS, Not encrypted]({{ site.baseurl }}/assets/images/post_242/console-08-storage.jpg)

**Bước 5: Advanced details.** Mở phần **Advanced details** cuối form:

- **IAM instance profile**: <mark>todo-ec2-role</mark>.

![Advanced details: IAM instance profile todo-ec2-role]({{ site.baseurl }}/assets/images/post_242/console-09-profile.jpg)

- **Credit specification**: đổi từ <mark>Unlimited</mark> sang <mark>Standard</mark>, để máy không bao giờ phát sinh tiền CPU vượt mức.
- **Metadata version**: <mark>V2 only (token required)</mark>. Đây đã là mặc định với AMI mới, chỉ cần kiểm tra.

![Metadata accessible Enabled, Metadata version V2 only (token required)]({{ site.baseurl }}/assets/images/post_242/console-10-imds.jpg)

- **User data**: bấm **Choose file** chọn <mark>~/aws-lab/ec2/user-data.sh</mark>, hoặc mở file, copy toàn bộ và dán vào ô.

![Ô User data chứa nội dung user-data.sh, phần cuối là unit systemd và lệnh systemctl enable --now todo]({{ site.baseurl }}/assets/images/post_242/console-11-userdata.jpg)

**Bước 6: xem lệnh CLI tương ứng, rồi launch.** Trước khi bấm **Launch instance**, bấm **Preview code** ở cột **Summary** bên phải. Console mở bảng **Console-to-Code** chứa lệnh <mark>aws ec2 run-instances</mark> sinh từ đúng những gì bạn vừa chọn. Đối chiếu với lệnh ở cách 2: cùng AMI, loại máy, subnet, Security Group, instance profile, credit, metadata.

![Console-to-Code: lệnh aws ec2 run-instances với --instance-type t3.micro, --network-interfaces, --credit-specification standard, --iam-instance-profile, --metadata-options]({{ site.baseurl }}/assets/images/post_242/console-12-preview-code.jpg)

Bấm **Launch instance**, rồi **View all instances**.

**Bước 7: xem máy đã chạy.** Bấm vào ID máy <mark>todo-ec2</mark>. Sau vài giây **Instance state** là <mark>Running</mark>. Trang chi tiết cho thấy mọi thứ đã cấu hình: IP công khai, IP riêng trong dải <mark>10.0.0.0/24</mark>, VPC và subnet, IAM role, IMDSv2 <mark>Required</mark>.

![Instance summary: Running, Public IPv4 address, Private IPv4 10.0.0.211, VPC todo-vpc, IAM role todo-ec2-role, IMDSv2 Required]({{ site.baseurl }}/assets/images/post_242/console-13-instance-summary.jpg)

Running chưa có nghĩa là app đã chạy: user data còn đang <mark>apt-get</mark>. Lần chạy của tác giả, <mark>/health</mark> trả lời sau khoảng 50 giây.

**Bước 8: vào máy bằng Session Manager.** Ở trang máy bấm **Connect**. Trong **Choose how to connect** chọn **SSM Session Manager**:

![Connect to instance: bốn cách kết nối, chọn SSM Session Manager]({{ site.baseurl }}/assets/images/post_242/console-14-connect-ssm.jpg)

Phần **SSM agent info** bên dưới phải hiện **Ping status** <mark>Online</mark>. Agent đã cài sẵn trong AMI Ubuntu; nó cần role có <mark>AmazonSSMManagedInstanceCore</mark> và đường ra Internet (máy ở public subnet có IP công khai nên có). Nếu chưa Online, đợi một phút rồi bấm nút làm mới.

![SSM agent info: Ping status Online, Session Manager connection status Connected, agent version 3.3.4793.0, IAM role todo-ec2-role]({{ site.baseurl }}/assets/images/post_242/console-15-ssm-agent.jpg)

Bấm **Connect**. Một tab mới mở ra với shell trên máy, đăng nhập là user <mark>ssm-user</mark>. Gõ thử các lệnh dưới (lệnh thứ hai chạy backup một lần):

```bash
whoami; systemctl is-active todo; curl -s localhost:8000/todos; echo
sudo -u todo bash -c 'set -a; . /etc/todo.env; python3 /opt/todo/backup_todos.py'
sudo -u todo bash -c 'set -a; . /etc/todo.env; python3 /opt/todo/backup_todos.py list'
curl -s -o /dev/null -w "%{http_code}\n" http://169.254.169.254/latest/meta-data/
T=$(curl -s -X PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
curl -s -H "X-aws-ec2-metadata-token: $T" http://169.254.169.254/latest/meta-data/iam/security-credentials/; echo
```

![Phiên Session Manager: whoami ra ssm-user, todo active, danh sách todo, một bản backup trên S3, metadata không token trả 401, có token trả todo-ec2-role]({{ site.baseurl }}/assets/images/post_242/console-16-ssm-shell.jpg)

Đọc từng dòng (ảnh chụp phiên của tác giả, đã chạy backup và thêm một todo từ laptop trước đó):

- App chạy dưới systemd (<mark>active</mark>) và trả danh sách todo.
- Script backup chạy dưới user <mark>todo</mark>, ghi được lên S3 mà **không có access key nào** trên máy: boto3 lấy credential tạm của <mark>todo-ec2-role</mark> qua IMDS. Đúng file <mark>backup_todos.py</mark> của bài 3, không sửa dòng nào.
- Gọi metadata **không có token** bị trả <mark>401</mark>: IMDSv2 đang bắt buộc. Có token thì đọc được tên role.

Gõ <mark>exit</mark> hoặc bấm **Terminate session** để đóng phiên (chỉ đóng phiên, không xoá máy). Giờ sang **Bước chung** để gọi API từ laptop.

##### Cách 2: CLI

**Bước 1: role và instance profile.** Trust policy cho EC2, managed policy cho SSM, inline policy cho backup. Khác với console, CLI phải tự tạo instance profile và bỏ role vào.

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
cd ~/aws-lab/ec2
cat > ec2-trust.json <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": {"Service": "ec2.amazonaws.com"},
    "Action": "sts:AssumeRole"
  }]
}
EOF
aws iam create-role --role-name todo-ec2-role \
  --assume-role-policy-document file://ec2-trust.json \
  --tags Key=Project,Value=aws-lab --query Role.Arn --output text
aws iam attach-role-policy --role-name todo-ec2-role \
  --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
aws iam put-role-policy --role-name todo-ec2-role --policy-name todo-backup \
  --policy-document file://$HOME/aws-lab/iam/todo-backup-policy.json
aws iam create-instance-profile --instance-profile-name todo-ec2-role \
  --query InstanceProfile.Arn --output text
aws iam add-role-to-instance-profile --instance-profile-name todo-ec2-role --role-name todo-ec2-role
```

```
arn:aws:iam::111122223333:role/todo-ec2-role
arn:aws:iam::111122223333:instance-profile/todo-ec2-role
```

**Bước 2: chạy máy.**

```bash
source ~/aws-lab/vpc/ids.env
sleep 10
INSTANCE_ID=$(aws ec2 run-instances \
  --image-id resolve:ssm:/aws/service/canonical/ubuntu/server/26.04/stable/current/amd64/hvm/ebs-gp3/ami-id \
  --instance-type t3.micro \
  --subnet-id $PUB_A --security-group-ids $APP_SG \
  --iam-instance-profile Name=todo-ec2-role \
  --metadata-options HttpTokens=required,HttpEndpoint=enabled \
  --credit-specification CpuCredits=standard \
  --user-data file://user-data.sh \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=todo-ec2},{Key=Project,Value=aws-lab}]' \
                       'ResourceType=volume,Tags=[{Key=Project,Value=aws-lab}]' \
  --query "Instances[0].InstanceId" --output text)
echo $INSTANCE_ID
aws ec2 wait instance-running --instance-ids $INSTANCE_ID
aws ec2 describe-instances --instance-ids $INSTANCE_ID \
  --query "Reservations[0].Instances[0].{State: State.Name, Type: InstanceType, AZ: Placement.AvailabilityZone, PrivateIp: PrivateIpAddress, PublicIp: PublicIpAddress, IMDS: MetadataOptions.HttpTokens}" \
  --output table
```

```
i-0abc1234def567890
----------------------------------
|        DescribeInstances       |
+------------+-------------------+
|  AZ        |  ap-southeast-1a  |
|  IMDS      |  required         |
|  PrivateIp |  10.0.0.119       |
|  PublicIp  |  18.140.3.232     |
|  State     |  running          |
|  Type      |  t3.micro         |
+------------+-------------------+
```

Từng tham số ứng với một ô trên form console:

- <mark>resolve:ssm:...</mark>: thay vì chép cứng AMI ID (khác nhau theo Region và đổi mỗi lần Canonical vá lỗi), CLI tra ID mới nhất từ một tham số công khai trong SSM Parameter Store do Canonical duy trì.
- <mark>--subnet-id</mark>, <mark>--security-group-ids</mark>: VPC suy ra từ subnet. Máy nhận IP công khai vì subnet đã bật auto-assign ở bài 6.
- <mark>--iam-instance-profile</mark>, <mark>--metadata-options</mark>, <mark>--credit-specification</mark>, <mark>--user-data</mark>: đúng các ô trong **Advanced details**.
- <mark>sleep 10</mark>: instance profile vừa tạo cần vài giây để lan khắp hệ thống IAM. Gọi <mark>run-instances</mark> ngay có thể gặp lỗi <mark>Invalid IAM Instance Profile name</mark>; gặp thì đợi rồi chạy lại.
- <mark>wait instance-running</mark>: tự hỏi lại trạng thái tới khi máy chạy. Lần chạy của tác giả mất 16 giây.

**Bước 3: chạy lệnh trên máy bằng Run Command.** Mở shell tương tác từ CLI cần lệnh <mark>aws ssm start-session</mark> và phải cài thêm [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html). Có một cách không cần cài gì và hợp với script hơn: **Run Command** gửi lệnh tới agent, chạy bằng root, rồi trả output về.

```bash
run_on_ec2() {  # chạy các lệnh trong file JSON trên máy, in stdout
  CMD_ID=$(aws ssm send-command --instance-ids $INSTANCE_ID --document-name AWS-RunShellScript \
    --parameters file://$1 --query Command.CommandId --output text)
  aws ssm wait command-executed --command-id $CMD_ID --instance-id $INSTANCE_ID
  aws ssm get-command-invocation --command-id $CMD_ID --instance-id $INSTANCE_ID \
    --query StandardOutputContent --output text
}
cat > backup.json <<'EOF'
{"commands": ["sudo -u todo bash -c 'set -a; . /etc/todo.env; python3 /opt/todo/backup_todos.py'"]}
EOF
cat > check.json <<'EOF'
{"commands": [
  "cloud-init status",
  "systemctl is-active todo",
  "sudo -u todo bash -c 'set -a; . /etc/todo.env; python3 /opt/todo/backup_todos.py list'"
]}
EOF
run_on_ec2 backup.json
run_on_ec2 check.json
```

```
Đã backup /var/lib/todo/todos.json lên s3://todo-backup-111122223333-ap-southeast-1/backups/todos-20261207-112657.json
status: done
active
2026-12-07 11:21      66  backups/todos-20261207-112123.json
2026-12-07 11:26      69  backups/todos-20261207-112657.json
```

<mark>cloud-init status: done</mark> nghĩa là user data đã chạy xong. Danh sách có hai bản backup vì tác giả làm cả hai cách; bạn làm một cách sẽ thấy một bản. Nếu lệnh đầu báo lỗi agent chưa sẵn sàng (<mark>InvalidInstanceId</mark>), đợi một phút cho agent đăng ký xong rồi chạy lại.

Run Command là cách người ta chạy việc quản trị trên hàng trăm máy cùng lúc mà không SSH vào từng máy: chọn máy theo tag, mọi lần chạy được lưu lại cùng output.

##### Bước chung cho cả hai cách: gọi todo API từ laptop

Tra máy theo tag <mark>Name</mark>, lưu ID để bài 9 dùng, rồi gọi API:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
INSTANCE_ID=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=todo-ec2 Name=instance-state-name,Values=running \
  --query "Reservations[0].Instances[0].InstanceId" --output text)
echo "INSTANCE_ID=$INSTANCE_ID" > ~/aws-lab/ec2/instance.env
PUBLIC_IP=$(aws ec2 describe-instances --instance-ids $INSTANCE_ID \
  --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
curl -s http://$PUBLIC_IP:8000/health; echo
curl -s -X POST http://$PUBLIC_IP:8000/todos -d '{"title": "Học AWS trên EC2"}'; echo
curl -s http://$PUBLIC_IP:8000/todos; echo
```

```
{"status": "ok"}
{"id": 1, "title": "Học AWS trên EC2", "created_at": 1796642809}
[{"id": 1, "title": "Học AWS trên EC2", "created_at": 1796642809}]
```

Todo API của bạn đang chạy trên AWS. Gói tin đi: laptop → Internet → Internet Gateway → route table của public subnet → Security Group (cổng 8000, đúng IP của bạn) → app. Thử gọi bằng điện thoại dùng 4G (IP khác): request bị treo tới timeout, vì Security Group không cho.

Nếu <mark>curl</mark> không trả gì, đợi thêm một phút (user data chưa chạy xong) rồi xem mục **Lỗi hay gặp**.

#### Dọn tài nguyên

**Làm tiếp bài 9 ngay**: giữ máy, bài 9 dùng nó. Máy tốn khoảng 0,02 USD mỗi giờ; đừng để qua đêm.

**Dừng ở đây**: terminate máy. Trên console: **Instances** → chọn <mark>todo-ec2</mark> → **Instance state** → **Terminate (delete) instance** → **Terminate (delete)**.

![Hộp thoại Terminate (delete) instance: cảnh báo ổ EBS gốc bị xoá cùng máy, nút Terminate (delete)]({{ site.baseurl }}/assets/images/post_242/console-17-terminate.jpg)

Bằng CLI:

```bash
source ~/aws-lab/ec2/instance.env
aws ec2 terminate-instances --instance-ids $INSTANCE_ID \
  --query "TerminatingInstances[0].[PreviousState.Name,CurrentState.Name]" --output text
aws ec2 wait instance-terminated --instance-ids $INSTANCE_ID
aws ec2 describe-instances --filters Name=tag:Project,Values=aws-lab \
  Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query "Reservations[].Instances[].InstanceId" --output text
aws ec2 describe-volumes --filters Name=tag:Project,Values=aws-lab --query "Volumes[].VolumeId" --output text
```

```
running	shutting-down
```

Hai lệnh cuối không in gì: không còn máy hay ổ đĩa nào của lab. Máy đã terminate vẫn hiện trong danh sách khoảng một giờ với trạng thái <mark>terminated</mark> rồi tự biến mất, không tốn tiền.

Role, bucket, Security Group và VPC miễn phí (bucket chỉ vài KB). Phần dọn của bài 9 xoá toàn bộ; nếu không làm bài 9, chạy phần đó luôn.

#### Lỗi hay gặp

- **<mark>curl</mark> bị treo rồi timeout**: gói tin bị chặn trên đường đi. Kiểm tra theo thứ tự: máy có IP công khai không (subnet chưa bật auto-assign thì cột Public IPv4 trống), máy có ở **public** subnet không, luật cổng 8000 của <mark>todo-app-sg</mark> có đúng IP hiện tại của bạn không (<mark>curl -s https://checkip.amazonaws.com</mark>; IP ở nhà đổi thì sửa luật theo bài 7).
- **<mark>Connection refused</mark>**: gói tin tới máy nhưng không có gì nghe cổng 8000. User data chưa xong, app lỗi, hoặc app nghe <mark>127.0.0.1</mark>. Vào máy bằng Session Manager, xem <mark>systemctl status todo</mark> và <mark>journalctl -u todo</mark>.
- **User data không chạy hoặc chạy lỗi**: log nằm ở <mark>/var/log/cloud-init-output.log</mark>. User data **chỉ chạy ở lần khởi động đầu**; sửa user data của máy đã chạy rồi reboot không làm nó chạy lại. Cách đúng là terminate và tạo máy mới.
- **Session Manager báo máy không kết nối được, Ping status không Online**: thiếu instance profile hoặc role thiếu <mark>AmazonSSMManagedInstanceCore</mark>, hoặc máy không có đường ra (private subnet không NAT và không có interface endpoint cho SSM). Gắn role vào máy đang chạy được (**Actions** → **Security** → **Modify IAM role**), agent nhận sau vài phút.
- **Script trên máy báo <mark>AccessDenied</mark> khi gọi S3**: role thiếu inline policy <mark>todo-backup</mark>, hoặc file policy còn account ID mẫu <mark>111122223333</mark>.
- **Máy nằm ở default VPC với Security Group <mark>launch-wizard-1</mark>**: quên bấm **Edit** ở Network settings. Terminate và tạo lại; xoá luôn <mark>launch-wizard-1</mark> đang mở SSH cho cả Internet.

#### Lưu ý khi làm thật

- Quản trị máy bằng Session Manager, không mở cổng 22. Nếu bắt buộc SSH, chỉ mở cho IP cụ thể, hoặc dùng EC2 Instance Connect.
- Không bao giờ để access key trên máy; luôn dùng instance profile. Luôn bắt buộc IMDSv2.
- Coi máy là thứ **thay được**: mọi thứ để dựng lại máy nằm trong user data (hoặc AMI, container image), dữ liệu quan trọng nằm ngoài máy (S3, RDS). Máy hỏng thì xoá và tạo cái mới, không vá tay.
- Vá hệ điều hành là trách nhiệm của bạn (mô hình trách nhiệm chung). Systems Manager Patch Manager tự động hoá việc này.
- Bật **termination protection** cho máy quan trọng để không lỡ tay terminate.
- Chọn loại máy theo số đo thật (CPU, RAM trong CloudWatch), không theo cảm tính; AWS Compute Optimizer gợi ý cỡ máy hợp lý.
- Gắn tag cho mọi thứ và đặt budget alarm (bài 2). Máy thử nghiệm bị quên là nguồn hoá đơn bất ngờ phổ biến nhất.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Ứng dụng trên EC2 cần gọi S3, DynamoDB | IAM role gắn qua instance profile, không dùng access key |
| Chạy script cài đặt khi máy khởi động lần đầu | User data |
| Vào máy không cần SSH key, không mở cổng 22, có log phiên | SSM Session Manager |
| Chống SSRF lấy credential từ metadata | Bắt buộc IMDSv2 |
| Tải ổn định 24/7 trong 1–3 năm, giảm chi phí | Savings Plans hoặc Reserved Instances |
| Việc chịu được gián đoạn, cần rẻ nhất | Spot Instances |
| Dữ liệu còn sau khi stop/start | EBS còn, instance store mất |
| Root volume khi terminate | Bị xoá theo mặc định (<mark>DeleteOnTermination</mark>), đổi được |
| Máy t3 chạy chậm hẳn sau một thời gian tải cao | Hết CPU credit (burstable); đổi Unlimited hoặc lên loại máy khác |
| Cần giấy phép phần mềm gắn với máy vật lý, hoặc yêu cầu tuân thủ không chung phần cứng | Dedicated Host (hoặc Dedicated Instance) |

#### Câu hỏi ôn tập

**1.** Một ứng dụng trên EC2 cần đọc ghi object trong một bucket S3. Cách an toàn nhất để cấp quyền?

- A. Tạo IAM user, lưu access key vào file cấu hình trên máy
- B. Gắn IAM role có quyền trên bucket đó cho máy qua instance profile
- C. Đặt access key vào user data
- D. Mở bucket public

<details markdown="1">
<summary>Đáp án</summary>

**B.** Code lấy credential tạm của role qua metadata, tự xoay vòng, không có khoá dài hạn nào nằm trên máy. A và C để lộ khoá dài hạn (user data đọc được qua metadata và console), D để lộ dữ liệu.
</details>

**2.** Đội vận hành cần vào shell của các máy EC2 trong private subnet, không muốn quản lý SSH key, không muốn mở cổng inbound nào và cần ghi lại ai đã vào. Dùng gì?

- A. Bastion host trong public subnet
- B. Mở cổng 22 cho IP văn phòng
- C. AWS Systems Manager Session Manager
- D. EC2 Serial Console

<details markdown="1">
<summary>Đáp án</summary>

**C.** Agent kết nối ra ngoài, quyền kiểm soát bằng IAM, phiên được ghi lại. Máy ở private subnet cần đường ra tới SSM (NAT hoặc interface endpoint). A và B vẫn cần SSH key và cổng mở.
</details>

**3.** Một công ty chạy web server trên EC2 với tải ổn định suốt ngày đêm và sẽ giữ nguyên ít nhất 3 năm. Kiểu mua nào rẻ nhất mà không có rủi ro bị thu hồi máy?

- A. On-Demand
- B. Spot Instances
- C. Savings Plans hoặc Reserved Instances 3 năm
- D. Dedicated Hosts

<details markdown="1">
<summary>Đáp án</summary>

**C.** Cam kết dài hạn cho tải ổn định giảm giá nhiều nhất. Spot rẻ hơn nhưng có thể bị thu hồi bất cứ lúc nào, không hợp web server duy nhất. Dedicated Host đắt hơn, dùng cho yêu cầu giấy phép hoặc tuân thủ.
</details>

**4.** Một developer sửa user data của máy đang chạy để cài thêm gói phần mềm, rồi reboot máy. Gói không được cài. Vì sao?

- A. User data chỉ chạy ở lần khởi động đầu tiên của máy
- B. Reboot không đọc lại cấu hình máy, phải stop/start
- C. User data cần quyền IAM riêng
- D. User data chỉ chạy trên Amazon Linux

<details markdown="1">
<summary>Đáp án</summary>

**A.** Theo mặc định cloud-init chỉ chạy user data ở lần boot đầu. Cách đúng là tạo máy mới với user data mới (hoặc dùng Run Command cho máy đang chạy).
</details>

**5.** Máy t3.micro của bạn chạy tốt vài giờ đầu, sau đó phản hồi chậm hẳn khi tải tăng, trong khi chế độ credit là Standard. Nguyên nhân khả dĩ nhất?

- A. Ổ EBS gp3 hết IOPS
- B. Máy đã dùng hết CPU credit và bị giới hạn về mức baseline
- C. Security Group giới hạn băng thông
- D. IMDSv2 làm chậm request

<details markdown="1">
<summary>Đáp án</summary>

**B.** Họ t là burstable: hết credit thì CPU bị giới hạn ở baseline. Bật Unlimited (trả thêm khi vượt) hoặc chuyển sang họ m/c nếu tải cao thường xuyên. Security Group không giới hạn băng thông (C sai).
</details>

#### Tóm tắt

- EC2 là máy chủ ảo toàn quyền: chọn AMI, loại máy, VPC/subnet, Security Group, instance profile, ổ EBS.
- User data dựng máy tự động ở lần boot đầu; máy nên dựng lại được bất cứ lúc nào.
- Quyền cho app đến từ IAM role qua instance profile và IMDSv2, không phải access key. Vào máy bằng Session Manager hoặc Run Command, không mở cổng 22.
- Tính tiền theo giây khi chạy; ổ EBS và IPv4 công khai tính riêng. Dọn ngay khi xong lab.
- Bài tiếp theo: IP công khai của máy đổi mỗi lần stop/start. Elastic IP giữ nó cố định, và cả hai đều tốn tiền.
