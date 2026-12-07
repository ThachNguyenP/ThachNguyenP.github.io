---
layout: post
title:  "225. AWS cho backend developer (Bài 10: ALB – đặt todo API sau load balancer)."
date:   2026-11-30 03:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ALB]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 10
---
[Bài trước]({{ site.baseurl }}/aws-services-part-18/) giữ IP của máy cố định bằng Elastic IP và kết luận: nên cho người dùng gọi **một tên DNS ổn định**, đừng gọi IP của máy. Bài này làm đúng việc đó. Todo API chuyển vào **private subnet**, chạy trên hai máy ở hai Availability Zone, và đứng sau một **Application Load Balancer** (ALB). Từ giờ chỉ ALB nhận request từ Internet; không ai gọi thẳng vào máy được nữa.

> **Trong bài này**
> - Bạn sẽ làm được: tạo Security Group cho ALB và nối chuỗi với Security Group của app, tạo target group có health check, tạo ALB internet-facing trải trên hai AZ, gọi todo API qua tên DNS của ALB, và tận mắt thấy vì sao app phải **stateless**. Làm bằng console trước, rồi bằng CLI.
> - Lab: 40 phút với console, thêm 15 phút nếu làm cả cách CLI. Chi phí: khoảng **0,07 USD mỗi giờ** khi mọi thứ chạy (ALB, hai IPv4 công khai của ALB, hai máy t3.micro). Làm xong trong một buổi thì tốn vài cent, nhưng ALB tính tiền theo giờ kể cả khi không ai gọi, nên **phải dọn** (cuối bài 13, hoặc ngay nếu dừng ở đây).
> - Đề thi: SAA-C03 D1 (chuỗi Security Group), D2 (thiết kế nhiều AZ), D3 (chọn loại load balancer), DVA-C03 D1 (ALB trước ứng dụng).

#### Là gì và giải quyết vấn đề gì

Trên VPS, bạn hay đặt Nginx phía trước làm reverse proxy chia request cho vài tiến trình. Khi cần nhiều máy, chính cái Nginx đó thành điểm chết duy nhất, và bạn phải tự vá, tự scale nó. **Elastic Load Balancing** là dịch vụ load balancer do AWS vận hành: tự trải ra nhiều AZ, tự tăng công suất theo tải, tự bỏ máy hỏng ra khỏi vòng chia.

**ALB** (Application Load Balancer) là loại làm việc ở **tầng 7**: nó hiểu HTTP, nhìn được đường dẫn, host, header, query string, rồi quyết định gửi request tới nhóm máy nào. Đây là cổng vào của hầu hết web app và API trên AWS.

![Sơ đồ lab: người dùng gọi DNS name của ALB; ALB todo-alb nằm ở hai public subnet, forward cổng 8000 tới hai máy todo-app trong hai private subnet ở hai AZ; SG của app chỉ nhận từ SG của ALB]({{ site.baseurl }}/assets/images/post_225/alb-lab.svg)

#### Khái niệm cần nhớ

- **Listener**: cổng và giao thức ALB lắng nghe, ví dụ <mark>HTTP:80</mark>, <mark>HTTPS:443</mark>. Mỗi listener có một **default action** và có thể thêm **rule**.
- **Rule**: điều kiện kèm hành động, xét theo thứ tự ưu tiên. Điều kiện là path (<mark>/api/*</mark>), host (<mark>admin.example.com</mark>), header, method, query string, IP nguồn. Hành động là **forward** (tới target group), **redirect** (ví dụ HTTP sang HTTPS, bài 13), **fixed response** (trả nội dung cố định), và trên HTTPS còn có xác thực người dùng (OIDC, Cognito) hoặc kiểm tra JWT trước khi forward.
- **Target group**: nhóm đích nhận request. **Target type** chọn một lần khi tạo: <mark>instance</mark> (máy EC2, lab dùng loại này), <mark>ip</mark> (địa chỉ IP, kể cả máy ngoài AWS qua VPN), <mark>lambda</mark>, hoặc <mark>alb</mark> (cho NLB đứng trước ALB). Task ECS dùng loại <mark>ip</mark>.
- **Health check**: ALB gọi định kỳ một đường dẫn trên **từng** target (lab: <mark>GET /health</mark> mỗi 10 giây). Đạt đủ số lần liên tiếp (healthy threshold) thì target vào vòng chia tải; trượt đủ số lần (unhealthy threshold) thì bị rút ra. Nếu **mọi** target đều unhealthy, ALB "fail open": vẫn chia cho tất cả.
- **Node của ALB**: ALB thực chất là nhiều máy do AWS quản lý, mỗi AZ bạn chọn có ít nhất một node đặt trong public subnet của AZ đó. **Tên DNS** của ALB trả về IP của các node; IP này **thay đổi** khi ALB co giãn, nên luôn dùng tên DNS, không bao giờ chép IP.
- **Cross-zone load balancing**: với ALB luôn bật, mỗi node chia đều cho target ở **mọi** AZ, không chỉ AZ của nó.
- **Deregistration delay** (connection draining): khi gỡ một target, ALB ngừng gửi request mới nhưng chờ request đang chạy xong, mặc định **300 giây**. Ngắn quá thì cắt ngang request; dài quá thì deploy và scale-in chậm (bài 11 sẽ thấy).
- **Client IP**: app thấy IP nguồn là IP của node ALB. IP thật của người dùng nằm trong header <mark>X-Forwarded-For</mark>; giao thức gốc trong <mark>X-Forwarded-Proto</mark>.

#### Khi nào dùng, khi nào không

| Loại | Tầng | Hợp với |
|---|---|---|
| **ALB** | 7: HTTP, HTTPS, HTTP/2, gRPC, WebSocket | Web, API, microservice; routing theo path, host, header; target là EC2, ECS, Lambda |
| **NLB** (Network LB) | 4: TCP, UDP, TLS | Giao thức không phải HTTP, cần **IP tĩnh** (mỗi AZ một Elastic IP), độ trễ rất thấp, hàng triệu request mỗi giây, giữ nguyên IP nguồn |
| **GWLB** (Gateway LB) | 3: gói IP | Đặt thiết bị mạng của hãng thứ ba (firewall, IDS) vào đường đi của traffic |
| CLB (Classic) | 4 và 7 | Thế hệ cũ, chỉ còn cho hệ thống cũ; đề thi hay đưa vào làm phương án sai |

Một máy duy nhất, không cần HTTPS, không cần scale thì ALB hơi thừa. Nhưng ngay khi cần nhiều máy, HTTPS bằng ACM (bài 13), Auto Scaling (bài 11) hay chạy ECS, ALB gần như là mặc định.

#### Chi phí

ALB tính tiền theo **giờ chạy** cộng **LCU** (Load Balancer Capacity Unit, đo theo kết nối mới, kết nối đang mở, băng thông và số lần đánh giá rule, lấy chiều cao nhất). Theo AWS Price List API ngày viết bài, ở Singapore: **0,0252 USD mỗi giờ ALB** và **0,008 USD mỗi LCU-giờ**. Lab chỉ dùng một phần nhỏ của một LCU.

Cộng thêm:

- **IPv4 công khai của ALB**: mỗi node internet-facing có một IPv4 công khai, tính như mọi IPv4 khác (bài 9). Hai AZ là hai địa chỉ.
- **Hai máy t3.micro** trong private subnet: 0,0132 USD mỗi giờ mỗi máy, **không** có IPv4 công khai nên không mất tiền IP.
- **Dữ liệu ra Internet**: vài nghìn request curl của lab không đáng kể.

Tổng khoảng **0,07 USD mỗi giờ**. Điểm cần nhớ: ALB **để không vẫn tốn tiền**. Môi trường thử xong là xoá. Giá mới nhất ở [trang giá Elastic Load Balancing](https://aws.amazon.com/elasticloadbalancing/pricing/).

#### Lab: todo API sau ALB

Mục tiêu: hai máy <mark>todo-app</mark> trong hai private subnet của <mark>todo-vpc</mark>, một target group <mark>todo-tg</mark>, một ALB <mark>todo-alb</mark> ở hai public subnet. Security Group của app chỉ nhận cổng 8000 **từ Security Group của ALB**, đúng chuỗi đã vẽ ở bài 7.

Như các bài trước, **chỉ làm một cách** (console hoặc CLI): tên <mark>todo-alb</mark>, <mark>todo-tg</mark>, <mark>todo-alb-sg</mark> là duy nhất. Muốn làm cả hai thì làm xong một cách, xoá ALB, target group và <mark>todo-alb-sg</mark>, rồi làm cách kia.

##### Chuẩn bị chung: VPC, Security Group và hai máy trong private subnet

Phần dọn ở cuối bài 9 đã xoá VPC. Nếu vậy, dựng lại bằng **bước chung** của [bài 6]({{ site.baseurl }}/aws-services-part-38/) (VPC, 4 subnet, route table, file <mark>~/aws-lab/vpc/ids.env</mark>) và [bài 7]({{ site.baseurl }}/aws-services-part-33/) (<mark>todo-app-sg</mark>, <mark>todo-db-sg</mark>). Cách nhanh nhất là chạy lại các khối lệnh CLI của hai bài đó, mất vài phút và miễn phí.

Kiểm tra trước khi đi tiếp:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
cat ~/aws-lab/vpc/ids.env
```

```
VPC_ID=vpc-0abc1234def567890
PUB_A=subnet-0abc1234def5000a1
PUB_B=subnet-0abc1234def5000b1
PRIV_A=subnet-0abc1234def5000a2
PRIV_B=subnet-0abc1234def5000b2
APP_SG=sg-0abc1234def5000f1
DB_SG=sg-0abc1234def5000f2
```

**User data cho máy trong private subnet.** Private subnet không có đường ra Internet (không NAT Gateway), nên <mark>apt-get</mark> trong user data của bài 8 sẽ treo rồi lỗi. May là app chỉ dùng thư viện chuẩn của Python, có sẵn trong Ubuntu. Bỏ hai dòng <mark>apt-get</mark> đi là đủ:

```bash
cd ~/aws-lab/ec2
[ -f user-data.sh ] || bash make-user-data.sh
sed '/apt-get/d' user-data.sh > user-data-private.sh
diff user-data.sh user-data-private.sh
```

```
4,5d3
< apt-get update
< apt-get install -y python3-boto3
```

Script backup lên S3 của bài 8 cần boto3 nên sẽ không chạy trên các máy này; bài này không dùng tới nó.

**Hai máy, mỗi AZ một máy.** Máy không có IP công khai, không cần instance profile (app không gọi API AWS nào), Security Group là <mark>todo-app-sg</mark>:

```bash
source ~/aws-lab/vpc/ids.env
for s in $PRIV_A $PRIV_B; do
  aws ec2 run-instances \
    --image-id resolve:ssm:/aws/service/canonical/ubuntu/server/26.04/stable/current/amd64/hvm/ebs-gp3/ami-id \
    --instance-type t3.micro --subnet-id $s --security-group-ids $APP_SG \
    --metadata-options HttpTokens=required,HttpEndpoint=enabled \
    --credit-specification CpuCredits=standard \
    --user-data file://user-data-private.sh \
    --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=todo-app},{Key=Project,Value=aws-lab}]' \
                         'ResourceType=volume,Tags=[{Key=Project,Value=aws-lab}]' \
    --query "Instances[0].[InstanceId,Placement.AvailabilityZone,PrivateIpAddress]" --output text
done
```

```
i-0abc1234def5000a1	ap-southeast-1a	10.0.10.80
i-0abc1234def5000b2	ap-southeast-1b	10.0.11.78
```

Hai máy này giờ không ai gọi được: không IP công khai, và Security Group chỉ mở cổng 8000 cho IP laptop của bạn (luật đó vô dụng với máy trong private subnet). ALB sẽ là đường vào duy nhất.

##### Cách 1: Console

Đăng nhập console, chọn Region **Asia Pacific (Singapore)**, gõ **EC2** vào ô tìm kiếm. Mọi thứ của bài này nằm trong EC2 console: **Security Groups**, **Target Groups**, **Load Balancers** ở thanh bên trái.

**Bước 1: Security Group cho ALB.** **Security Groups** → **Create security group**:

- **Security group name**: <mark>todo-alb-sg</mark>; **Description**: <mark>todo ALB: HTTP/HTTPS from Internet</mark>; **VPC**: <mark>todo-vpc</mark>.
- **Inbound rules** → **Add rule** hai lần: **Type** <mark>HTTP</mark>, **Source type** <mark>Anywhere-IPv4</mark>; **Type** <mark>HTTPS</mark>, **Source type** <mark>Anywhere-IPv4</mark>. Cổng 443 để sẵn cho bài 13.
- **Tags**: <mark>Name</mark> = <mark>todo-alb-sg</mark>, <mark>Project</mark> = <mark>aws-lab</mark>.

![Inbound rules của todo-alb-sg: HTTP 80 và HTTPS 443 từ 0.0.0.0/0, kèm cảnh báo về nguồn 0.0.0.0/0]({{ site.baseurl }}/assets/images/post_225/console-01-alb-sg.jpg)

Console cảnh báo nguồn <mark>0.0.0.0/0</mark> mở cho mọi IP. Với ALB public đó chính là ý định: đây là cửa trước của hệ thống. Bấm **Create security group**.

**Bước 2: app chỉ nhận từ ALB.** Mở <mark>todo-app-sg</mark> → **Inbound rules** → **Edit inbound rules**:

- **Delete** luật cổng 8000 từ IP laptop (<mark>my-laptop</mark>) của bài 7.
- **Add rule**: **Type** <mark>Custom TCP</mark>, **Port range** <mark>8000</mark>, **Source** gõ <mark>todo-alb-sg</mark> rồi chọn đúng Security Group đó, **Description** <mark>from-alb</mark>.

![Edit inbound rules của todo-app-sg: Custom TCP 8000, nguồn là security group của ALB, mô tả from-alb]({{ site.baseurl }}/assets/images/post_225/console-02-app-sg-from-alb.jpg)

Bấm **Save rules**. Luật ghi nguồn là **một Security Group**, không phải IP: ALB thêm node, đổi IP, luật vẫn đúng.

**Bước 3: target group.** **Target Groups** → **Create target group**.

- **Choose a target type**: <mark>Instances</mark>. Mỗi loại ghi rõ dùng được cho ALB, NLB hay GWLB.

![Create target group: target type Instances, IP addresses, Lambda function, Application Load Balancer]({{ site.baseurl }}/assets/images/post_225/console-03-tg-type.jpg)

- **Target group name**: <mark>todo-tg</mark>. **Protocol : Port**: <mark>HTTP</mark> : <mark>8000</mark> (cổng app nghe trên máy, không phải cổng 80 của ALB). **VPC**: <mark>todo-vpc</mark>. **Protocol version**: <mark>HTTP1</mark>.
- **Health checks**: **Health check path** <mark>/health</mark>. Mở **Advanced health check settings**: **Healthy threshold** <mark>2</mark>, **Unhealthy threshold** <mark>2</mark>.

![Health check path /health; Advanced health check settings: health check port Traffic port, healthy threshold 2, unhealthy threshold 2]({{ site.baseurl }}/assets/images/post_225/console-04-tg-health-a.jpg)

- **Timeout** để <mark>5</mark> giây, **Interval** đổi thành <mark>10</mark> giây, **Success codes** <mark>200</mark>. Mặc định là 30 giây và 5 lần đạt, tức một máy mới cần hai phút rưỡi mới nhận traffic; lab rút xuống 20 giây cho đỡ chờ.
- **Target optimizer** để <mark>Off</mark>. Thêm tag <mark>Project</mark> = <mark>aws-lab</mark> ở cuối form.

![Timeout 5 giây, interval 10 giây, success codes 200, target optimizer Off]({{ site.baseurl }}/assets/images/post_225/console-05-tg-health-b.jpg)

Bấm **Next**. Ở **Register targets** tick hai máy <mark>todo-app</mark>, **Ports for the selected instances** để <mark>8000</mark>, bấm **Include as pending below**. Hai máy hiện trong **Review targets**:

![Review targets: hai máy todo-app, cổng 8000, trạng thái Running, security group todo-app-sg]({{ site.baseurl }}/assets/images/post_225/console-06-tg-register.jpg)

Bấm **Create target group**. Trang của <mark>todo-tg</mark> cho thấy 2 target ở trạng thái <mark>Unused</mark> và **Load balancer** là <mark>None associated</mark>: target group chưa được listener nào dùng nên ALB chưa health check gì cả.

![Target group todo-tg vừa tạo: 2 total targets, 2 Unused, load balancer None associated]({{ site.baseurl }}/assets/images/post_225/console-07-tg-unused.jpg)

**Bước 4: tạo ALB.** **Load Balancers** → **Create load balancer** → ở ô **Application Load Balancer** bấm **Create**.

- **Load balancer name**: <mark>todo-alb</mark>. **Scheme**: <mark>Internet-facing</mark> (có IP công khai, phải đặt ở public subnet). **Load balancer IP address type**: <mark>IPv4</mark>.

![Basic configuration: tên todo-alb, scheme Internet-facing, mô tả Internal chỉ có IP riêng]({{ site.baseurl }}/assets/images/post_225/console-08-alb-basic.jpg)

- **Network mapping**: **VPC** <mark>todo-vpc</mark>. Tick **ap-southeast-1a** và **ap-southeast-1b**, mỗi AZ chọn subnet **public** (<mark>todo-subnet-public1-ap-southeast-1a</mark>, <mark>todo-subnet-public2-ap-southeast-1b</mark>). Dòng nhỏ dưới mỗi subnet phải ghi **Route table: IGW**; chọn nhầm private subnet thì ALB internet-facing không nhận được traffic.

![Availability Zones and subnets: tick ap-southeast-1a và 1b, chọn hai public subnet, route table IGW]({{ site.baseurl }}/assets/images/post_225/console-09-alb-subnets.jpg)

- **Security groups**: console chọn sẵn Security Group <mark>default</mark> của VPC. **Bỏ nó đi** (bấm dấu x), chọn <mark>todo-alb-sg</mark>.
- **Listeners and routing**: listener <mark>HTTP:80</mark>, **Routing action** <mark>Forward to target groups</mark>, **Target group** <mark>todo-tg</mark>.

![Listener HTTP:80, default action Forward to target groups, target group todo-tg, weight 1 (100%)]({{ site.baseurl }}/assets/images/post_225/console-10-alb-listener.jpg)

- Thêm tag <mark>Project</mark> = <mark>aws-lab</mark>. Kéo xuống **Summary** và đối chiếu: Internet-facing, hai public subnet, <mark>todo-alb-sg</mark>, <mark>HTTP:80</mark> forward tới <mark>todo-tg</mark>.

![Summary: internet-facing, IPv4, VPC todo-vpc, hai subnet public, security group todo-alb-sg, listener HTTP:80 forward tới 1 target group]({{ site.baseurl }}/assets/images/post_225/console-11-alb-summary.jpg)

Bấm **Create load balancer**. **Status** là <mark>Provisioning</mark> khoảng hai phút rồi chuyển <mark>Active</mark>. Trang chi tiết có **DNS name** (dạng <mark>todo-alb-1234567890.ap-southeast-1.elb.amazonaws.com</mark>), **Hosted zone** <mark>Z1LMS91P8CMLE5</mark> (mã cố định của mọi ALB ở Singapore, bài 12 dùng tới), và hai subnet ở hai AZ.

![todo-alb Active: hosted zone Z1LMS91P8CMLE5, VPC, hai subnet ở apse1-az1 và apse1-az2]({{ site.baseurl }}/assets/images/post_225/console-12-alb-active.jpg)

**Bước 5: xem đường đi của request.** Tab **Listeners and rules** cho thấy listener <mark>HTTP:80</mark> với một rule mặc định forward tới <mark>todo-tg</mark>:

![Listeners and rules: HTTP:80, default action forward to target group todo-tg 100%, 1 rule]({{ site.baseurl }}/assets/images/post_225/console-13-alb-listeners.jpg)

Tab **Resource map** vẽ lại cả chuỗi: listener → rule → target group, kèm số target theo trạng thái (2 healthy):

![Resource map: listener HTTP:80, rule mặc định forward, target group todo-tg với 2 target healthy]({{ site.baseurl }}/assets/images/post_225/console-14-alb-resource-map.jpg)

Mở lại <mark>todo-tg</mark> → tab **Targets**. Sau vài lần health check, cả hai máy chuyển <mark>Healthy</mark>:

![Registered targets của todo-tg: hai máy todo-app ở ap-southeast-1a và 1b, cổng 8000, Healthy]({{ site.baseurl }}/assets/images/post_225/console-15-tg-healthy.jpg)

Sang **Bước chung** để gọi API.

##### Cách 2: CLI

**Bước 1: Security Group cho ALB và chuỗi với app.**

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/vpc/ids.env
mkdir -p ~/aws-lab/alb
MY_IP=$(curl -s https://checkip.amazonaws.com)

ALB_SG=$(aws ec2 create-security-group --group-name todo-alb-sg \
  --description "todo ALB: HTTP/HTTPS from Internet" --vpc-id $VPC_ID \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-alb-sg},{Key=Project,Value=aws-lab}]' \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $ALB_SG \
  --ip-permissions 'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0}]' \
                   'IpProtocol=tcp,FromPort=443,ToPort=443,IpRanges=[{CidrIp=0.0.0.0/0}]' \
  --query "SecurityGroupRules[].[FromPort,CidrIpv4]" --output text

# app: bỏ luật từ laptop, chỉ nhận cổng 8000 từ SG của ALB
aws ec2 revoke-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,IpRanges=[{CidrIp=$MY_IP/32}]" --query Return
aws ec2 authorize-security-group-ingress --group-id $APP_SG \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,UserIdGroupPairs=[{GroupId=$ALB_SG,Description=from-alb}]" \
  --query "SecurityGroupRules[].[FromPort,ReferencedGroupInfo.GroupId]" --output text
```

```
80	0.0.0.0/0
443	0.0.0.0/0
true
8000	sg-0abc1234def5000f3
```

Nếu IP của bạn đã đổi từ bài 7, lệnh <mark>revoke</mark> báo không tìm thấy luật; xoá luật cũ trên console hoặc thay <mark>$MY_IP</mark> bằng IP cũ.

**Bước 2: target group và đăng ký hai máy.**

```bash
TG_ARN=$(aws elbv2 create-target-group --name todo-tg \
  --protocol HTTP --port 8000 --vpc-id $VPC_ID --target-type instance \
  --health-check-path /health --health-check-interval-seconds 10 \
  --healthy-threshold-count 2 --unhealthy-threshold-count 2 \
  --tags Key=Project,Value=aws-lab \
  --query "TargetGroups[0].TargetGroupArn" --output text)
echo $TG_ARN
IDS=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=todo-app Name=instance-state-name,Values=running \
  --query "Reservations[].Instances[].InstanceId" --output text)
echo $IDS
aws elbv2 register-targets --target-group-arn $TG_ARN \
  --targets $(for i in $IDS; do printf 'Id=%s ' $i; done)
```

```
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-tg/0abc1234def56789
i-0abc1234def5000b2 i-0abc1234def5000a1
```

<mark>--port 8000</mark> là cổng trên máy. <mark>register-targets</mark> không truyền cổng riêng nên dùng cổng của target group.

**Bước 3: ALB và listener.**

```bash
ALB_ARN=$(aws elbv2 create-load-balancer --name todo-alb \
  --type application --scheme internet-facing --ip-address-type ipv4 \
  --subnets $PUB_A $PUB_B --security-groups $ALB_SG \
  --tags Key=Project,Value=aws-lab \
  --query "LoadBalancers[0].LoadBalancerArn" --output text)
aws elbv2 create-listener --load-balancer-arn $ALB_ARN \
  --protocol HTTP --port 80 \
  --default-actions Type=forward,TargetGroupArn=$TG_ARN \
  --tags Key=Project,Value=aws-lab \
  --query "Listeners[0].ListenerArn" --output text
date -u +%T
aws elbv2 wait load-balancer-available --load-balancer-arns $ALB_ARN
aws elbv2 wait target-in-service --target-group-arn $TG_ARN
date -u +%T
aws elbv2 describe-target-health --target-group-arn $TG_ARN \
  --query "TargetHealthDescriptions[].[Target.Id,Target.Port,TargetHealth.State]" --output table
```

```
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/app/todo-alb/0abc1234def56789/0abc1234def5678a
12:34:38
12:36:24
--------------------------------------------
|           DescribeTargetHealth           |
+----------------------+-------+-----------+
|  i-0abc1234def5000b2 |  8000 |  healthy  |
|  i-0abc1234def5000a1 |  8000 |  healthy  |
+----------------------+-------+-----------+
```

- <mark>--subnets</mark>: hai public subnet ở hai AZ, VPC suy ra từ subnet. ALB bắt buộc ít nhất hai AZ.
- <mark>--security-groups</mark>: chỉ định rõ, nếu không ALB nhận Security Group <mark>default</mark> của VPC.
- Hai lệnh <mark>wait</mark> tự hỏi lại trạng thái. Lần chạy của tác giả, ALB từ lúc tạo tới <mark>active</mark> mất 1 phút 46 giây, và lúc đó hai target đã <mark>healthy</mark>.

##### Bước chung cho cả hai cách: gọi todo API qua ALB

Tra mọi thứ theo tên, lưu vào <mark>~/aws-lab/alb/ids.env</mark> cho các bài sau:

```bash
export AWS_PROFILE=admin AWS_DEFAULT_REGION=ap-southeast-1
source ~/aws-lab/vpc/ids.env
mkdir -p ~/aws-lab/alb
cat > ~/aws-lab/alb/ids.env <<EOF
ALB_SG=$(aws ec2 describe-security-groups --filters Name=vpc-id,Values=$VPC_ID Name=group-name,Values=todo-alb-sg --query "SecurityGroups[0].GroupId" --output text)
TG_ARN=$(aws elbv2 describe-target-groups --names todo-tg --query "TargetGroups[0].TargetGroupArn" --output text)
ALB_ARN=$(aws elbv2 describe-load-balancers --names todo-alb --query "LoadBalancers[0].LoadBalancerArn" --output text)
ALB_DNS=$(aws elbv2 describe-load-balancers --names todo-alb --query "LoadBalancers[0].DNSName" --output text)
EOF
source ~/aws-lab/alb/ids.env
echo $ALB_DNS
curl -s -i http://$ALB_DNS/health | head -1
curl -s -i http://$ALB_DNS/khong-co | head -1
```

```
todo-alb-1234567890.ap-southeast-1.elb.amazonaws.com
HTTP/1.1 200 OK
HTTP/1.1 404 Not Found
```

Request đi: laptop → DNS của ALB → một node ALB ở public subnet → <mark>todo-alb-sg</mark> cho cổng 80 → listener → target group → một máy ở private subnet (<mark>todo-app-sg</mark> cho cổng 8000 từ ALB). <mark>404</mark> ở đây là của app, không phải của ALB: ALB không biết đường dẫn nào hợp lệ, nó chuyển hết cho app.

**Thử thêm todo rồi đọc lại vài lần:**

```bash
curl -s -X POST http://$ALB_DNS/todos -d '{"title": "Học ALB"}'; echo
curl -s -X POST http://$ALB_DNS/todos -d '{"title": "Viết bài về ALB"}'; echo
for i in 1 2 3 4 5 6; do curl -s http://$ALB_DNS/todos; echo; done
```

```
{"id": 1, "title": "Học ALB", "created_at": 1796646997}
{"id": 2, "title": "Viết bài về ALB", "created_at": 1796647001}
[{"id": 1, "title": "Học ALB", "created_at": 1796646750}]
[{"id": 1, "title": "Học ALB", "created_at": 1796646997}, {"id": 2, "title": "Viết bài về ALB", "created_at": 1796647001}]
[{"id": 1, "title": "Học ALB", "created_at": 1796646750}]
[{"id": 1, "title": "Học ALB", "created_at": 1796646997}, {"id": 2, "title": "Viết bài về ALB", "created_at": 1796647001}]
[{"id": 1, "title": "Học ALB", "created_at": 1796646750}]
[{"id": 1, "title": "Học ALB", "created_at": 1796646750}]
```

Danh sách nhảy qua lại giữa **hai phiên bản khác nhau**. Mỗi máy ghi todo vào file <mark>/var/lib/todo/todos.json</mark> trên ổ đĩa của chính nó: cả hai POST đều rơi vào một máy, máy còn lại chỉ có một todo cũ từ lần thử console trước đó của tác giả (để ý <mark>created_at</mark> khác nhau). Mỗi request GET được chia cho một máy nên bạn thấy lúc này lúc kia. Thứ tự không đều đặn vì có hai node ALB, mỗi curl mở kết nối mới có thể vào node khác.

Đây là bài học quan trọng nhất của bài: **sau load balancer, app phải stateless**. Dữ liệu phải nằm ngoài máy (RDS ở bài 16, DynamoDB ở bài 19), phiên đăng nhập nằm trong cookie ký số, Valkey hoặc DynamoDB. Bật **sticky session** (target group → **Attributes** → **Stickiness**) cho cùng người dùng vào cùng máy thì đỡ triệu chứng, nhưng không chữa bệnh: máy đó chết là mất dữ liệu.

#### Dọn tài nguyên

**Làm tiếp bài 11 ngay**: giữ nguyên mọi thứ, bài 11 dùng target group và ALB này. ALB và hai máy tốn khoảng 0,07 USD mỗi giờ; đừng để qua đêm.

**Dừng ở đây**: chạy khối **dọn toàn bộ đợt bài 10–13** ở cuối [bài 13]({{ site.baseurl }}/aws-services/). Khối đó tra mọi thứ theo tên và bỏ qua phần chưa làm (Auto Scaling, Route 53, chứng chỉ), nên dùng được dù bạn dừng ở bài nào. Trên console, thứ tự là: **Load Balancers** → xoá <mark>todo-alb</mark> → **Target Groups** → xoá <mark>todo-tg</mark> → **Instances** → terminate hai máy <mark>todo-app</mark> → **VPC** → xoá <mark>todo-vpc</mark> (xoá kèm subnet và các Security Group).

#### Lỗi hay gặp

- **Target mãi <mark>Unhealthy</mark>, lý do <mark>Request timed out</mark>**: health check không tới được máy. Gần như luôn là Security Group của app thiếu luật cổng 8000 từ <mark>todo-alb-sg</mark>, hoặc luật mở nhầm cổng.
- **Target <mark>Unhealthy</mark>, lý do <mark>Health checks failed with these codes: [404]</mark>**: sai **Health check path**, hoặc app trả mã khác 200 (ví dụ 301 khi app tự redirect sang HTTPS). Sửa path hoặc **Success codes**.
- **<mark>502 Bad Gateway</mark>**: ALB tới được máy nhưng app đóng kết nối hoặc trả rác; thường là app vừa crash, hoặc keep-alive timeout của app ngắn hơn **idle timeout** của ALB (mặc định 60 giây).
- **<mark>503 Service Temporarily Unavailable</mark>**: target group không có target nào được đăng ký (hoặc listener trỏ sai target group). Khi có target mà tất cả unhealthy, ALB vẫn thử gửi (fail open) và bạn thường gặp 502 hoặc 504 thay vì 503.
- **<mark>504 Gateway Timeout</mark>**: app xử lý lâu hơn idle timeout, hoặc gói tin tới máy bị chặn giữa đường.
- **curl tới DNS của ALB bị treo**: <mark>todo-alb-sg</mark> thiếu cổng 80, ALB đang gắn Security Group <mark>default</mark>, hoặc ALB internet-facing đặt nhầm ở private subnet.
- **Xoá target group báo <mark>ResourceInUse</mark>** ngay sau khi xoá ALB: listener chưa biến mất hẳn. Đợi 10–20 giây rồi xoá lại.
- **User data treo ở <mark>apt-get</mark>** với máy trong private subnet: không có đường ra Internet. Bỏ <mark>apt-get</mark>, dùng AMI dựng sẵn, hoặc thêm NAT Gateway (tốn tiền, bài 6).

#### Lưu ý khi làm thật

- Chỉ Security Group của ALB mở ra Internet. Máy app ở private subnet, nhận traffic **từ Security Group của ALB**, không từ dải IP.
- Health check nên gọi một endpoint rẻ, không phụ thuộc database. Nếu <mark>/health</mark> kiểm tra cả database, database chậm một chút là ALB rút hết máy ra cùng lúc.
- Đặt **deregistration delay** vừa đủ cho request dài nhất của bạn (API thường 30–60 giây), không để mặc định 300 giây.
- Ghi log truy cập của ALB (**Attributes** → **Access logs**) vào S3 để điều tra lỗi 5xx; CloudWatch có sẵn metric <mark>HTTPCode_Target_5XX_Count</mark>, <mark>TargetResponseTime</mark>, <mark>UnHealthyHostCount</mark>.
- Bật **deletion protection** cho ALB của production.
- Gắn **AWS WAF** vào ALB khi cần chặn tấn công tầng ứng dụng (SQL injection, bot, giới hạn tốc độ).
- Muốn thấy IP thật của người dùng trong log app, đọc <mark>X-Forwarded-For</mark>, đừng đọc IP nguồn của kết nối.

#### Góc ôn thi

| Đề hỏi | Đáp án thường là |
|---|---|
| Định tuyến theo đường dẫn (<mark>/api</mark>, <mark>/images</mark>) hoặc theo host tới các nhóm máy khác nhau | ALB với listener rule |
| Cần IP tĩnh cho load balancer, hoặc giao thức TCP/UDP không phải HTTP | NLB |
| Đặt firewall của hãng thứ ba vào đường đi của traffic | Gateway Load Balancer |
| Gọi Lambda qua HTTP mà không cần API Gateway | ALB với target type <mark>lambda</mark> |
| App cần IP thật của người dùng sau ALB | Header <mark>X-Forwarded-For</mark> |
| Không cắt request đang chạy khi gỡ máy | Deregistration delay (connection draining) |
| Người dùng mất phiên đăng nhập khi request sang máy khác | Lưu phiên ngoài máy (ElastiCache, DynamoDB); sticky session chỉ là chữa cháy |
| Chỉ cho EC2 nhận traffic từ load balancer | SG của EC2 có nguồn là SG của load balancer |
| Xác thực người dùng trước khi vào app mà không sửa code | ALB action authenticate (Cognito, OIDC) |
| Chặn SQL injection, giới hạn tốc độ ở tầng 7 | AWS WAF gắn vào ALB |

#### Câu hỏi ôn tập

**1.** Một công ty chạy web app trên EC2 sau ALB. Họ muốn request <mark>/api/*</mark> tới nhóm máy API và request <mark>/static/*</mark> tới nhóm máy khác. Cách đơn giản nhất?

- A. Hai ALB, mỗi ALB một nhóm máy, phân biệt bằng hai tên miền
- B. Một ALB với hai target group và listener rule theo path
- C. Một NLB với hai listener khác cổng
- D. Route 53 weighted routing giữa hai nhóm máy

<details markdown="1">
<summary>Đáp án</summary>

**B.** Routing theo path là việc của listener rule trên ALB. NLB ở tầng 4 không nhìn thấy đường dẫn (C). A tốn thêm một ALB và buộc client đổi tên miền; D chia theo tỷ lệ, không theo path.
</details>

**2.** Một ứng dụng game dùng giao thức UDP, cần hàng triệu kết nối và đối tác yêu cầu một IP cố định để whitelist. Chọn load balancer nào?

- A. Application Load Balancer
- B. Network Load Balancer với Elastic IP ở mỗi AZ
- C. Classic Load Balancer
- D. ALB đặt sau CloudFront

<details markdown="1">
<summary>Đáp án</summary>

**B.** NLB hỗ trợ UDP, hiệu năng rất cao, và mỗi AZ gắn được một Elastic IP. ALB chỉ làm HTTP/HTTPS và IP của nó thay đổi.
</details>

**3.** Sau khi đặt app sau ALB, target luôn ở trạng thái unhealthy với lý do "Request timed out", trong khi app chạy bình thường trên máy. Nguyên nhân khả dĩ nhất?

- A. Health check path sai
- B. Security Group của máy không cho cổng của app từ Security Group của ALB
- C. ALB chưa có chứng chỉ HTTPS
- D. Máy không có IP công khai

<details markdown="1">
<summary>Đáp án</summary>

**B.** Timeout nghĩa là gói tin không tới hoặc không có phản hồi. Path sai sẽ trả mã lỗi như 404 chứ không timeout (A). ALB nói chuyện với máy bằng IP riêng, máy không cần IP công khai (D).
</details>

**4.** Sau khi thêm máy thứ hai sau ALB, người dùng phản ánh lúc thấy dữ liệu mới, lúc không. Cách khắc phục đúng về lâu dài?

- A. Bật sticky session trên target group
- B. Tăng health check interval
- C. Chuyển dữ liệu và phiên ra kho dùng chung như RDS, DynamoDB hoặc ElastiCache
- D. Đổi ALB sang NLB

<details markdown="1">
<summary>Đáp án</summary>

**C.** App phải stateless để chạy nhiều máy. Sticky session (A) che triệu chứng nhưng mất dữ liệu khi máy bị thay, và làm tải lệch.
</details>

**5.** Đội vận hành thấy mỗi lần deploy, một số request dài khoảng 20 giây bị cắt ngang khi máy cũ bị gỡ khỏi target group. Nên chỉnh gì?

- A. Tăng deregistration delay lên lớn hơn thời gian request dài nhất
- B. Giảm unhealthy threshold
- C. Bật cross-zone load balancing
- D. Tăng idle timeout của ALB lên 4000 giây

<details markdown="1">
<summary>Đáp án</summary>

**A.** Deregistration delay cho request đang chạy hoàn tất trước khi gỡ hẳn target. Nếu nó đang bị đặt thấp hơn 20 giây thì phải tăng lên. Idle timeout (D) là thời gian chờ khi kết nối im lặng, không liên quan việc gỡ máy.
</details>

#### Tóm tắt

- ALB là load balancer tầng 7 do AWS vận hành: listener → rule → target group → target, có health check cho từng target.
- ALB internet-facing nằm ở public subnet của ít nhất hai AZ; máy app nằm ở private subnet, chỉ nhận traffic từ Security Group của ALB.
- Luôn gọi ALB bằng tên DNS. App thấy IP người dùng qua <mark>X-Forwarded-For</mark>.
- Sau load balancer, app phải stateless; lab cho thấy hai máy giữ hai danh sách todo khác nhau.
- ALB tính tiền theo giờ và LCU, để không vẫn tốn. Xoá khi xong.
