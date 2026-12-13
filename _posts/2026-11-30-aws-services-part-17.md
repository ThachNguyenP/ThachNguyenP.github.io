---
layout: post
title:  "240. AWS cho backend developer (Bài 17: Load balancer phần 2: listener rule, chia traffic v1/v2, sticky session, cross-zone; NLB và GWLB)."
date:   2026-11-30 10:40:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, ELB, ALB, NLB, GWLB, Listener Rule, Sticky Session, Cross-zone, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 17
---
Ở Bài 16, listener của ALB chỉ có **một hành động mặc định**: mọi request đều forward tới một target group. Thực tế thường cần nhiều hơn:

- Chặn `/admin` không cho ra Internet.
- Gửi một phần nhỏ traffic sang bản mới để thử trước (**canary**).
- Đổi đường dẫn cũ sang trang mới.
- Giữ một người dùng ở lại cùng một máy.
- Phục vụ giao thức không phải HTTP, hoặc cần IP cố định.

Bài này dùng lại stack `infra/alb` của Bài 16, thêm một nhóm máy **v2**, rồi lần lượt làm từng việc trên. Cuối bài dựng một **Network Load Balancer** để so với ALB, và xem **Gateway Load Balancer** dùng vào việc gì.

> **Trong bài này**
> - Bạn sẽ làm được: tạo **listener rule** theo path, host, header; trả **fixed response** và **redirect** ngay tại ALB; chia traffic **80/20 giữa v1 và v2** rồi chuyển hẳn sang v2; bật **sticky session** ở hai mức (máy và target group) và đọc cookie ALB đặt; so sánh ba **thuật toán** chia tải; tắt/bật **cross-zone** trên NLB và thấy khác biệt; dựng NLB có Security Group; hiểu GWLB dùng khi nào; làm lại tất cả bằng Terraform.
> - Lab: 60 phút. Chi phí: khoảng **0,15 USD**. ALB và NLB mỗi cái 0,0252 USD/giờ cộng IPv4 public của chúng; bốn máy `t4g.micro`. GWLB chỉ xem trên console, không tạo.
> - Đề thi SAA-C03: D2 và D3. Đề hay hỏi: route theo path/host, chọn ALB hay NLB, sticky session, cross-zone, GWLB cho firewall.

> **Thuật ngữ trong bài**
> - **Listener rule**: luật trong listener: *nếu* request khớp điều kiện *thì* làm hành động. Mỗi rule có một **priority**.
> - **Canary**: đưa một phần nhỏ người dùng sang bản mới để thử, rồi tăng dần.
> - **Weighted target group**: một hành động forward chia traffic cho nhiều target group theo trọng số.
> - **Sticky session** (session affinity): giữ một người dùng ở lại cùng một máy (hoặc cùng một target group) qua cookie.
> - **Cross-zone load balancing**: node của load balancer ở AZ này được gửi request cho máy ở AZ khác.
> - **GENEVE**: giao thức bọc gói tin mà GWLB dùng để chuyển gói tin tới thiết bị bảo mật, cổng UDP 6081.

#### 1. Listener rule

##### 1.1. ALB đọc rule thế nào

Mỗi listener có một danh sách rule, cộng với **rule mặc định** (default) nằm cuối cùng:

1. ALB xét các rule theo **priority từ nhỏ tới lớn** (1 tới 50 000).
2. **Rule đầu tiên khớp** thì làm hành động của rule đó và **dừng**.
3. Không rule nào khớp thì làm hành động mặc định.

Một rule có:

| Phần | Gồm những gì |
|---|---|
| **Điều kiện** (*Conditions*) | **Host header**, **Path**, **Query string**, **HTTP request method**, **HTTP header**, **Source IP**. Một rule có nhiều điều kiện thì phải khớp **tất cả** (AND). Một điều kiện có nhiều giá trị thì khớp **một** là đủ (OR). Tối đa 5 giá trị điều kiện mỗi rule |
| **Transform** (tuỳ chọn) | Sửa host header hoặc URL trước khi gửi đi |
| **Hành động** (*Actions*) | **Forward** tới một hoặc nhiều target group, **Redirect** sang URL khác, **Return fixed response** trả nội dung cố định |

Với listener HTTPS còn có hành động xác thực người dùng (Cognito, OIDC) trước khi forward. Bài này dùng HTTP nên không có.

##### 1.2. Tạo rule đầu tiên trên console: chặn `/admin`

**EC2 → Load balancers → todo-alb-tf → Listeners and rules → HTTP:80 → Add rule**. Bước 1 chọn điều kiện:

![Add rule, bước 1: Conditions (0 values), Define 1-5 condition values; menu Add condition mở ra với sáu loại: Host header, Path, Query string, HTTP request method, HTTP header, Source IP]({{ site.baseurl }}/assets/images/post_240/console-01-rule-conditions.jpg)

![Điều kiện Path (value) = /admin*; Match pattern type: Value matching (đang chọn, khớp kiểu glob với * và ?) hoặc Regex matching; Path condition value /admin*, phân biệt hoa thường; Add OR condition value; còn thêm được 4 giá trị điều kiện]({{ site.baseurl }}/assets/images/post_240/console-02-rule-path.jpg)

Rồi chọn hành động **Return fixed response**:

![Actions: Routing action có ba lựa chọn Forward to target groups, Redirect to URL, Return fixed response (đang chọn); Response code 403 (2xx, 4xx, 5xx); Content type text/plain; Response body admin is not public]({{ site.baseurl }}/assets/images/post_240/console-03-rule-fixed-response.jpg)

Bước 2 đặt priority:

![Set rule priority: Listener rules (2): rule mới với ô Priority điền 10 (giá trị 1-50,000), điều kiện Path (value) = /admin*; dòng Last (default), Default, If no other rule applies; nút Reset priorities, Add gap between priorities]({{ site.baseurl }}/assets/images/post_240/console-04-rule-priority.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Condition: Path** | So đường dẫn (không gồm query string) | `/admin*` | |
| **Match pattern type** | **Value matching**: glob, `*` là nhiều ký tự, `?` là một ký tự. **Regex matching**: biểu thức chính quy | Value matching | Regex khi glob không đủ diễn đạt |
| **Path condition value** | Mẫu cần khớp. **Phân biệt hoa thường** | `/admin*` | Xem mục 1.3: mẫu này rộng hơn ta tưởng |
| **Routing action** | Forward, Redirect, hoặc Return fixed response | Return fixed response | |
| **Response code** | Mã HTTP trả về, nhóm 2xx, 4xx, 5xx | 403 | 503 cho trang "đang bảo trì" |
| **Content type / Response body** | Nội dung trả về, tối đa 1024 ký tự | `text/plain`, `admin is not public` | `text/html` cho trang bảo trì |
| **Priority** | Thứ tự xét, nhỏ xét trước | 10 | Chừa khoảng cách (10, 20, 30…) để sau này chèn rule vào giữa |

Bước 3 xem lại rồi **Add rule**.

##### 1.3. Thử rule `/admin*`

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
DNS=$(aws elbv2 describe-load-balancers --names todo-alb-tf --query "LoadBalancers[0].DNSName" --output text)
U=http://$DNS
curl -s -i $U/admin/users
curl -s -o /dev/null -w '%{http_code}\n' $U/administrator
curl -s -o /dev/null -w '%{http_code}\n' $U/Admin
```

```
HTTP/1.1 403 Forbidden
Server: awselb/2.0
Content-Type: text/plain; charset=utf-8
Content-Length: 19
Connection: keep-alive

admin is not public
403
404
```

Ba điều:

- `Server: awselb/2.0`: chính ALB trả lời, request **không hề tới máy**. Fixed response hợp cho việc chặn sớm, trang bảo trì, hay trả `/robots.txt` mà không tốn tài nguyên máy.
- `/administrator` cũng bị chặn, vì `/admin*` khớp mọi đường dẫn **bắt đầu bằng** `/admin`. Muốn chỉ chặn `/admin` và những gì bên dưới thì dùng hai giá trị `/admin` và `/admin/*` (bản Terraform ở mục 8 làm vậy).
- `/Admin` lọt qua và tới app (app trả 404), vì so khớp path **phân biệt hoa thường**. Rule ở load balancer không thay được việc kiểm tra quyền trong app.

##### 1.4. Thêm nhóm máy v2

Để có chỗ mà route, tạo hai máy chạy cùng code nhưng `APP_VERSION=v2`, và một target group mới cho chúng. Cách tạo giống Bài 16, mục 2.2 và 3.4; SG dùng lại `todo-app-tf-sg` của stack Terraform:

```bash
AMI=$(aws ssm get-parameter --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64 --query Parameter.Value --output text)
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
SGAPP=$(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-app-tf-sg --query "SecurityGroups[0].GroupId" --output text)
PRIV_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-a --query "Subnets[0].SubnetId" --output text)
PRIV_B=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-private-b --query "Subnets[0].SubnetId" --output text)
for X in a b; do
  if [ $X = a ]; then SUB=$PRIV_A; else SUB=$PRIV_B; fi
  aws ec2 run-instances --image-id $AMI --instance-type t4g.micro --subnet-id $SUB --security-group-ids $SGAPP \
    --user-data file://userdata-v2.sh --metadata-options HttpTokens=required \
    --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=todo-api-v2-$X},{Key=Project,Value=aws-lab}]" \
    --query "Instances[0].[InstanceId,Placement.AvailabilityZone,PrivateIpAddress]" --output text
done
aws elbv2 create-target-group --name todo-api-v2-tg --protocol HTTP --port 8000 --vpc-id $VPC \
  --health-check-path /health --health-check-interval-seconds 10 --healthy-threshold-count 2 \
  --tags Key=Project,Value=aws-lab --query "TargetGroups[0].TargetGroupArn" --output text
```

```
i-030a881277620042a	ap-southeast-1a	10.0.10.145
i-089c9053755a7669c	ap-southeast-1b	10.0.11.43
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-v2-tg/bc0a70ba84ea7301
```

```bash
TG2=$(aws elbv2 describe-target-groups --names todo-api-v2-tg --query "TargetGroups[0].TargetGroupArn" --output text)
V2A=i-030a881277620042a; V2B=i-089c9053755a7669c
aws elbv2 register-targets --target-group-arn $TG2 --targets Id=$V2A Id=$V2B
```

Một cái bẫy nhỏ trong lần chạy thật: ngay sau đó tôi chạy `aws elbv2 wait target-in-service --target-group-arn $TG2` và lệnh này **treo mãi**. Lý do giống Bài 16, mục 3.4: target group **chưa có rule nào dùng**, nên ALB không health check, target nằm ở `unused`:

```
i-030a881277620042a	unused	Target.NotInUse
i-089c9053755a7669c	unused	Target.NotInUse
```

Tạo rule trước, rồi mới chờ.

##### 1.5. Thêm rule bằng CLI

```bash
ALB=$(aws elbv2 describe-load-balancers --names todo-alb-tf --query "LoadBalancers[0].LoadBalancerArn" --output text)
LST=$(aws elbv2 describe-listeners --load-balancer-arn $ALB --query "Listeners[0].ListenerArn" --output text)
TG1=$(aws elbv2 describe-target-groups --names todo-api-tf-tg --query "TargetGroups[0].TargetGroupArn" --output text)

# 20: host v2.todo.test → v2
aws elbv2 create-rule --listener-arn $LST --priority 20 \
  --conditions Field=host-header,Values=v2.todo.test \
  --actions Type=forward,TargetGroupArn=$TG2 --query "Rules[0].RuleArn" --output text
# 30: header X-Canary: 1 → v2
aws elbv2 create-rule --listener-arn $LST --priority 30 \
  --conditions "Field=http-header,HttpHeaderConfig={HttpHeaderName=X-Canary,Values=[1]}" \
  --actions Type=forward,TargetGroupArn=$TG2 --query "Rules[0].RuleArn" --output text
# 50: /api/* → 80% v1, 20% v2
aws elbv2 create-rule --listener-arn $LST --priority 50 \
  --conditions Field=path-pattern,Values="/api/*" \
  --actions "Type=forward,ForwardConfig={TargetGroups=[{TargetGroupArn=$TG1,Weight=80},{TargetGroupArn=$TG2,Weight=20}]}" \
  --query "Rules[0].RuleArn" --output text
```

```
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/75774ea20d613b6d
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/8f302f36b59a0c6a
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/e229f74de2294e4a
```

```bash
aws elbv2 describe-rules --listener-arn $LST --query "Rules[].[Priority,Conditions[0].Field,Actions[0].Type]" --output table
```

```
-----------------------------------------------
|                DescribeRules                |
+---------+----------------+------------------+
|  10     |  path-pattern  |  fixed-response  |
|  20     |  host-header   |  forward         |
|  30     |  http-header   |  forward         |
|  50     |  path-pattern  |  forward         |
|  default|  None          |  forward         |
+---------+----------------+------------------+
```

Rule 40, **redirect** `/docs` sang tài liệu ALB, giữ nguyên query string. Lần đầu viết kiểu rút gọn như trên thì lỗi:

```bash
aws elbv2 create-rule --listener-arn $LST --priority 40 --conditions Field=path-pattern,Values=/docs \
  --actions "Type=redirect,RedirectConfig={Protocol=HTTPS,Host=docs.aws.amazon.com,Port=443,Path=/elasticloadbalancing/latest/application/introduction.html,Query=#{query},StatusCode=HTTP_301}"
```

```
aws: [ERROR]: An error occurred (ParamValidation): Error parsing parameter '--actions': Expected: ',', received: '}' for input:
 Type=redirect,RedirectConfig={Protocol=HTTPS,Host=docs.aws.amazon.com,Port=443,Path=/elasticloadbalancing/latest/application/introduction.html,Query=#{query},StatusCode=HTTP_301}
                                                                                                                                                                                 ^
```

`#{query}` là biến của ALB (giữ query string gốc), nhưng dấu `{}` của nó làm cú pháp rút gọn của AWS CLI hiểu nhầm. Gặp giá trị có dấu ngoặc thì chuyển sang **JSON**:

```bash
cat > redirect.json <<'EOF'
[{"Type": "redirect", "RedirectConfig": {"Protocol": "HTTPS", "Host": "docs.aws.amazon.com", "Port": "443",
  "Path": "/elasticloadbalancing/latest/application/introduction.html", "Query": "#{query}", "StatusCode": "HTTP_301"}}]
EOF
aws elbv2 create-rule --listener-arn $LST --priority 40 --conditions Field=path-pattern,Values=/docs \
  --actions file://redirect.json --query "Rules[0].RuleArn" --output text
```

```
arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/5b5b34ebeed37b33
```

Trong redirect, ngoài `#{query}` còn có `#{host}`, `#{path}`, `#{port}`, `#{protocol}` để giữ lại phần tương ứng của URL gốc. Ví dụ quen thuộc nhất: chuyển mọi request HTTP sang HTTPS (Bài 22) chỉ cần `Protocol=HTTPS, Port=443`, các phần khác giữ nguyên.

Trên console, danh sách rule giờ như sau:

![Listener rules (6): 10 Path = /admin* → Return fixed response 403; 20 Host header = v2.todo.test → Forward to todo-api-v2-tg 1 (100%); 30 HTTP header X-Canary = 1 → Forward to todo-api-v2-tg; 40 Path = /docs → Redirect to HTTPS://docs.aws.amazon.com/… Status code HTTP_301; 50 Path = /api/* → Forward to todo-api-tf-tg 80 (80%) và todo-api-v2-tg 20 (20%), Target group stickiness 300 s; Last (default) → Forward to todo-api-tf-tg 1 (100%)]({{ site.baseurl }}/assets/images/post_240/console-11-listener-rules.jpg)

(Ảnh chụp sau mục 3, nên rule 50 đã bật stickiness.)

##### 1.6. Thử từng rule

```bash
for i in $(seq 1 10); do curl -s -H 'Host: v2.todo.test' $U/api/info | jq -r .version; done | sort | uniq -c
for i in $(seq 1 10); do curl -s -H 'X-Canary: 1' $U/api/info | jq -r .version; done | sort | uniq -c
curl -s -i "$U/docs?lang=vi" | grep -iE '^(HTTP|Location|Server)'
for i in $(seq 1 200); do curl -s $U/api/info | jq -r .version; done | sort | uniq -c
```

```
  10 v2
  10 v2
HTTP/1.1 301 Moved Permanently
Server: awselb/2.0
Location: https://docs.aws.amazon.com:443/elasticloadbalancing/latest/application/introduction.html?lang=vi
 163 v1
  37 v2
```

- Host `v2.todo.test` và header `X-Canary: 1`: **10/10 tới v2**. Đặt header là cách đơn giản để đội QA thử bản mới trên production mà người dùng thường không thấy.
- `/docs?lang=vi` được redirect, query `lang=vi` giữ nguyên nhờ `#{query}`.
- 200 request vào `/api/info`: **163 v1, 37 v2**, tức 81,5/18,5, sát với 80/20.

`curl -H 'Host: …'` chỉ là cách thử. Thật sự thì bạn trỏ tên miền `v2.todo.test` vào ALB bằng Route 53 (Bài 20), và trình duyệt tự gửi đúng host header.

Lần chạy đầu, ngay sau khi tạo rule 40, `/docs` trả về **404 từ app** (`Server: BaseHTTP/0.6 Python/3.9.25`): rule mới chưa kịp tới mọi node của ALB. Gọi lại vài giây sau thì được 301. Rule mới hay đổi rule cần vài giây mới có hiệu lực; mục 8 còn gặp lại chuyện này.

#### 2. Chia traffic giữa v1 và v2

Rule 50 là **weighted target group**: một hành động forward, nhiều target group, mỗi group một trọng số (0 tới 999). ALB chia theo tỉ lệ trọng số.

Dùng để:

- **Canary**: 95/5, 80/20, rồi 50/50, rồi 0/100. Mỗi bước xem lỗi và độ trễ của v2 (Bài 47) rồi mới tăng.
- **Blue/green**: hai môi trường đầy đủ, chuyển 0/100 một lần, có lỗi thì chuyển ngược lại ngay, không cần chờ DNS.

So với đổi DNS sang ALB mới: đổi trọng số **có hiệu lực sau vài giây** và không bị cache DNS của người dùng giữ lại.

Mục 8 đổi trọng số bằng Terraform và đo thời gian có hiệu lực.

#### 3. Sticky session

##### 3.1. Hai mức sticky

| Mức | Bật ở đâu | Cookie | Giữ người dùng ở lại |
|---|---|---|---|
| **Target** (máy) | Thuộc tính của **target group** | `AWSALB` (do ALB tạo) hoặc cookie của app | Cùng **một máy** trong target group |
| **Target group** | Hành động **forward** có nhiều target group | `AWSALBTG` | Cùng **một target group** (ví dụ luôn ở v1 hay luôn ở v2) |

Mức target group cần cho canary: người dùng đã rơi vào v2 thì nên ở lại v2, đừng lúc v1 lúc v2.

##### 3.2. Bật trên console

**Target groups → todo-api-v2-tg → Attributes → Edit**:

![Target selection configuration: Stickiness: Turn on stickiness (đã tick), ghi chú không dùng được với thuật toán Weighted random và không bật được nếu Cross-zone load balancing đang tắt; Stickiness type: Load balancer generated cookie (đang chọn) hoặc Application-based cookie; Stickiness duration 5 minutes (1 second - 7 days); Cross-zone load balancing: Inherit settings from load balancer attributes (dùng cài đặt cross-zone của ALB, mặc định bật)]({{ site.baseurl }}/assets/images/post_240/console-10-tg-stickiness-crosszone.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Turn on stickiness** | Bật sticky mức máy | Bật | |
| **Load balancer generated cookie** | ALB tự tạo cookie `AWSALB` | Chọn | |
| **Application-based cookie** | Dựa vào cookie của app (bạn nhập tên cookie). ALB tạo thêm cookie riêng tên `AWSALBAPP` | | App đã có session cookie và muốn sticky theo vòng đời của nó |
| **Stickiness duration** | Bao lâu thì hết dính | 5 phút | Bằng thời gian một phiên làm việc |
| **Cross-zone load balancing** | Kế thừa từ ALB, hoặc bật/tắt riêng cho target group này | Kế thừa | Mục 5 |

##### 3.3. Bật bằng CLI, và một lỗi

```bash
aws elbv2 modify-target-group-attributes --target-group-arn $TG2 \
  --attributes Key=stickiness.enabled,Value=true Key=stickiness.type,Value=lb_cookie Key=stickiness.lb_cookie.duration_seconds,Value=300
```

```
aws: [ERROR]: An error occurred (InvalidConfigurationRequest) when calling the ModifyTargetGroupAttributes operation: This target group appears behind a rule with group stickiness disabled (arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/e229f74de2294e4a). You must enable group stickiness before enabling target stickiness
```

`todo-api-v2-tg` đang nằm trong rule 50 (chia 80/20). AWS không cho dính vào một máy của v2 trong khi chính v2 thì lúc được chọn lúc không. Phải bật **group stickiness** ở rule 50 trước:

```bash
R50=$(aws elbv2 describe-rules --listener-arn $LST --query "Rules[?Priority=='50'].RuleArn" --output text)
cat > weighted-sticky.json <<EOF
[{"Type": "forward", "ForwardConfig": {
  "TargetGroups": [{"TargetGroupArn": "$TG1", "Weight": 80}, {"TargetGroupArn": "$TG2", "Weight": 20}],
  "TargetGroupStickinessConfig": {"Enabled": true, "DurationSeconds": 300}}}]
EOF
aws elbv2 modify-rule --rule-arn $R50 --actions file://weighted-sticky.json \
  --query "Rules[0].Actions[0].ForwardConfig.TargetGroupStickinessConfig"
aws elbv2 modify-target-group-attributes --target-group-arn $TG2 \
  --attributes Key=stickiness.enabled,Value=true Key=stickiness.type,Value=lb_cookie Key=stickiness.lb_cookie.duration_seconds,Value=300 \
  --query "Attributes[?Key=='stickiness.enabled'||Key=='stickiness.type'||Key=='stickiness.lb_cookie.duration_seconds']" --output text
```

```
{
    "Enabled": true,
    "DurationSeconds": 300
}
stickiness.type	lb_cookie
stickiness.lb_cookie.duration_seconds	300
stickiness.enabled	true
```

##### 3.4. Thử sticky mức máy

Trước khi bật, 10 request vào v2 chia 5/5 cho hai máy. Sau khi bật:

```bash
curl -s -i -c jar.txt -H 'Host: v2.todo.test' $U/api/info | grep -iE '^(HTTP|Set-Cookie)|host'
for i in $(seq 1 10); do curl -s -b jar.txt -H 'Host: v2.todo.test' $U/api/info | jq -r .host; done | sort | uniq -c
for i in $(seq 1 10); do curl -s -H 'Host: v2.todo.test' $U/api/info | jq -r .host; done | sort | uniq -c
```

```
HTTP/1.1 200 OK
Set-Cookie: AWSALB=<…>; Expires=Wed, 16 Dec 2026 07:14:12 GMT; Path=/
Set-Cookie: AWSALBCORS=<…>; Expires=Wed, 16 Dec 2026 07:14:12 GMT; Path=/; SameSite=None
{"version": "v2", "host": "ip-10-0-11-43.ap-southeast-1.compute.internal"}
  10 ip-10-0-11-43.ap-southeast-1.compute.internal
   5 ip-10-0-10-145.ap-southeast-1.compute.internal
   5 ip-10-0-11-43.ap-southeast-1.compute.internal
```

- ALB đặt hai cookie: `AWSALB`, và `AWSALBCORS` cùng giá trị nhưng có `SameSite=None` để dùng được khi trang web gọi API ở tên miền khác (CORS).
- **Gửi kèm cookie: 10/10 vào cùng một máy.** Không gửi cookie (như `curl` không có `-b`): vẫn chia 5/5. Sticky hoàn toàn dựa vào việc client giữ và gửi lại cookie.
- `Expires` của cookie ghi 7 ngày sau, dù ta đặt 300 giây. Thời hạn 300 giây do ALB tự kiểm khi đọc cookie; đừng dựa vào `Expires` để đoán thời gian dính.

##### 3.5. Thử sticky mức target group

Rule 50 chia 80/20 và có group stickiness. Lấy cookie một lần, rồi gửi 20 request kèm cookie đó:

```bash
curl -s -c jar2.txt $U/api/info > /dev/null
for i in $(seq 1 20); do curl -s -b jar2.txt $U/api/info | jq -r '.version+" "+.host'; done | sort | uniq -c
cut -f6 jar2.txt | grep AWSALB
```

```
  10 v1 ip-10-0-10-54.ap-southeast-1.compute.internal
  10 v1 ip-10-0-11-243.ap-southeast-1.compute.internal
AWSALBTGCORS
AWSALBTG
```

- 20/20 request ở **v1**: cookie `AWSALBTG` giữ client ở lại target group được chọn lần đầu.
- Nhưng trong v1 vẫn chia **10/10 cho hai máy**: target group v1 không bật sticky mức máy. Hai mức độc lập với nhau.

##### 3.6. Khi nào không nên dùng sticky

- **Tải lệch**: vài người dùng nặng dính vào một máy, máy đó quá tải trong khi máy khác rảnh.
- **Máy hỏng thì vẫn mất session**: nếu cookie trỏ tới một máy đã hỏng, ALB chọn máy khác, và session nằm trong RAM của máy cũ mất theo.
- **Scale out chậm có tác dụng**: máy mới chỉ nhận người dùng mới, người cũ vẫn dính máy cũ.

Như Bài 16, mục 4.4: cách đúng là app **stateless**, session ở ElastiCache (Bài 31) hay DynamoDB (Bài 32). Sticky là cách chữa tạm cho app cũ chưa sửa được.

#### 4. Thuật toán chia tải

![Load balancing algorithm: Round robin - default (chia đều lần lượt, hợp khi các request giống nhau về độ nặng); Least outstanding requests (gửi cho target đang có ít request dở dang nhất, hợp khi request nặng nhẹ khác nhau, không dùng chung với Slow start); Weighted random (chia ngẫu nhiên đều, cần bật Anomaly mitigation để dùng Automatic Target Weights); Slow start duration 0 seconds (30-900 giây hoặc 0 để tắt, không dùng chung với Least outstanding requests và Weighted random)]({{ site.baseurl }}/assets/images/post_240/console-09-tg-algorithm.jpg)

| Thuật toán | Cách chọn target | Hợp với | Không dùng chung với |
|---|---|---|---|
| **Round robin** (mặc định) | Lần lượt từng target | Request giống nhau, máy giống nhau. Bài 16 thấy chia 5/5 | |
| **Least outstanding requests** | Target đang có **ít request dở dang nhất** | Request nặng nhẹ khác nhau (báo cáo, upload xen với đọc nhẹ) | Slow start |
| **Weighted random** | Ngẫu nhiên; bật **anomaly mitigation** thì ALB tự giảm phần cho target trả lỗi nhiều hơn hẳn các target khác | Muốn ALB tự tránh những máy đang có vấn đề nhưng vẫn qua được health check | Slow start, sticky session |

Theo ghi chú trên console (Bài 16, ảnh tab Targets), anomaly detection chỉ áp dụng khi target group có **ít nhất 3 target healthy**, nên lab hai máy không thử được.

#### 5. Cross-zone load balancing

##### 5.1. Vấn đề

DNS chia request đều cho các **node** của load balancer, mỗi AZ một node. Câu hỏi là node ở AZ a có được gửi request cho máy ở AZ b không:

![Hai khung so sánh. Khung Tắt: node LB ở AZ a nhận 50% và chỉ gửi cho 2 máy cùng AZ, mỗi máy 25%; node ở AZ b nhận 50% chia cho 8 máy, mỗi máy 6,25%. Khung Bật: hai node gửi chéo sang cả hai AZ, cả 10 máy mỗi máy 10%]({{ site.baseurl }}/assets/images/post_240/cross-zone.svg)

Khi tắt và số máy giữa các AZ lệch nhau, máy ở AZ ít máy bị dồn tải. Điều này hay xảy ra khi một AZ hết dung lượng, hoặc Auto Scaling vừa thay máy.

| Load balancer | Mặc định | Đổi được ở đâu | Tiền |
|---|---|---|---|
| **ALB** | **Bật** | Luôn bật ở mức load balancer; tắt được cho **từng target group** (ảnh ở mục 3.2) | Không tính phí truyền dữ liệu giữa AZ cho phần này |
| **NLB** | **Tắt** | Bật ở mức load balancer, hoặc từng target group | Bật thì **có tính** phí truyền dữ liệu giữa AZ |
| **GWLB** | **Tắt** | Như NLB | Như NLB |

##### 5.2. Thử trên NLB

ALB luôn bật nên khó thấy khác biệt. NLB mặc định tắt, thử ở đó. Mục 6 tạo NLB `todo-nlb` trỏ tới hai máy v1 (một máy mỗi AZ); ở đây gọi thẳng **từng node** bằng `curl --resolve` để bỏ qua việc DNS chọn node:

```bash
aws elbv2 describe-load-balancer-attributes --load-balancer-arn $NLB \
  --query "Attributes[?Key=='load_balancing.cross_zone.enabled']" --output text
aws ec2 describe-network-interfaces --filters "Name=description,Values=ELB net/todo-nlb/*" \
  --query "NetworkInterfaces[].[AvailabilityZone,PrivateIpAddress,Association.PublicIp]" --output text
# với mỗi node:
for i in $(seq 1 10); do curl -s --resolve $NDNS:80:<IP node> http://$NDNS/api/info | jq -r .host; done | sort | uniq -c
```

```
load_balancing.cross_zone.enabled	false
ap-southeast-1b	10.0.1.250	54.254.x.x
ap-southeast-1a	10.0.0.173	18.141.x.x
## cross-zone TẮT
# node ap-southeast-1b
  10 ip-10-0-11-243.ap-southeast-1.compute.internal
# node ap-southeast-1a
  10 ip-10-0-10-54.ap-southeast-1.compute.internal
```

Mỗi node chỉ gửi cho máy **cùng AZ**: node ở 1b chỉ gửi tới `10.0.11.x`, node ở 1a chỉ gửi tới `10.0.10.x`. Giờ bật cross-zone:

```bash
aws elbv2 modify-load-balancer-attributes --load-balancer-arn $NLB \
  --attributes Key=load_balancing.cross_zone.enabled,Value=true \
  --query "Attributes[?Key=='load_balancing.cross_zone.enabled']" --output text
# chờ khoảng 30 giây rồi thử lại như trên
```

```
load_balancing.cross_zone.enabled	true
## cross-zone BẬT
# node ap-southeast-1b
   5 ip-10-0-10-54.ap-southeast-1.compute.internal
   5 ip-10-0-11-243.ap-southeast-1.compute.internal
# node ap-southeast-1a
   4 ip-10-0-10-54.ap-southeast-1.compute.internal
   6 ip-10-0-11-243.ap-southeast-1.compute.internal
```

Giờ mỗi node chia cho cả hai AZ.

Một hệ quả nữa của việc tắt cross-zone: nếu một AZ **không còn máy healthy nào**, node ở AZ đó không có chỗ gửi. NLB rút IP của node đó khỏi DNS để người dùng đi sang AZ khác, nhưng client đã cache IP cũ vẫn có thể gặp lỗi một lúc.

#### 6. Network Load Balancer

##### 6.1. Khác ALB ở đâu

| | ALB | NLB |
|---|---|---|
| Tầng | 7: hiểu HTTP | 4: chỉ thấy TCP, UDP, TLS |
| Listener | HTTP, HTTPS | TCP, UDP, TCP_UDP, TLS |
| Route theo path, host, header | Có | Không |
| IP | Đổi theo thời gian, chỉ dùng DNS | **Một IP mỗi AZ, giữ nguyên** suốt đời NLB; tự chọn được **Elastic IP** của bạn |
| Số AZ tối thiểu | 2 | 1 |
| IP nguồn tới máy | IP của ALB; IP thật ở `X-Forwarded-For` | Theo tài liệu AWS: target kiểu instance thì máy thấy **IP thật của client** |
| Security Group | Bắt buộc | Tuỳ chọn, nhưng **chỉ gắn được lúc tạo** |
| Target | Instance, IP, Lambda | Instance, IP, **ALB** |
| Dùng khi | Web, API | Giao thức không phải HTTP (game, IoT, MQTT, database proxy), cần IP cố định để đối tác whitelist, cần độ trễ thấp nhất, cần PrivateLink |

Một mẫu hay gặp: **NLB đứng trước ALB** (target kiểu ALB) để vừa có IP cố định của NLB, vừa có rule HTTP của ALB.

##### 6.2. Trên console

**Create load balancer → Network Load Balancer**. Khác form ALB ở hai chỗ:

![Network mapping của NLB: VPC todo-vpc; Availability Zones and subnets ghi "Select one or more Availability Zones"; ap-southeast-1a đã tick, subnet todo-public-a 10.0.0.0/24; IPv4 address: Assigned by AWS (đang chọn) hoặc Use an Elastic IP address]({{ site.baseurl }}/assets/images/post_240/console-06-nlb-mapping.jpg)

- **Chọn một AZ cũng được** ("Select one or more").
- Mỗi AZ có ô **IPv4 address**: để AWS cấp, hoặc dùng **Elastic IP** của bạn. Ô Elastic IP xám trong ảnh vì tài khoản lab không có EIP nào đang rảnh.

![Security groups - recommended: ghi chú Security groups support on Network Load Balancers can only be enabled at creation by including at least one security group, có thể đổi SG sau khi tạo; SG phải cho phép NLB nói chuyện với target ở cả cổng listener và cổng health check; ô chọn đang có default (sg-e8269b92)]({{ site.baseurl }}/assets/images/post_240/console-05-nlb-sg.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Availability Zones** | Ít nhất **một** | Hai AZ, subnet public | Luôn chọn đủ AZ có target |
| **IPv4 address** | AWS cấp, hoặc gắn Elastic IP | AWS cấp | Đối tác cần whitelist IP từ trước, hoặc muốn giữ IP khi tạo lại NLB |
| **Security groups** | Bỏ trống thì NLB **không bao giờ** có SG được nữa | `todo-nlb-sg` | Luôn gắn: SG của máy tham chiếu được SG của NLB như với ALB |
| **Listener protocol** | TCP, UDP, TCP_UDP, TLS | TCP:80 | TLS để NLB giải mã (cần chứng chỉ, Bài 22) |

##### 6.3. Bằng CLI

```bash
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
PUB_B=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-b --query "Subnets[0].SubnetId" --output text)
IA=$(aws ec2 describe-instances --filters Name=tag:Name,Values=todo-api-tf-a Name=instance-state-name,Values=running --query "Reservations[0].Instances[0].InstanceId" --output text)
IB=$(aws ec2 describe-instances --filters Name=tag:Name,Values=todo-api-tf-b Name=instance-state-name,Values=running --query "Reservations[0].Instances[0].InstanceId" --output text)

# SG cho NLB, và cho máy app nhận cổng 8000 từ SG đó
SGN=$(aws ec2 create-security-group --group-name todo-nlb-sg --description "TCP 80 from Internet to NLB" --vpc-id $VPC \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-nlb-sg},{Key=Project,Value=aws-lab}]' --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SGN --ip-permissions 'IpProtocol=tcp,FromPort=80,ToPort=80,IpRanges=[{CidrIp=0.0.0.0/0}]' \
  --query "SecurityGroupRules[].[FromPort,CidrIpv4]" --output text
aws ec2 authorize-security-group-ingress --group-id $SGAPP \
  --ip-permissions "IpProtocol=tcp,FromPort=8000,ToPort=8000,UserIdGroupPairs=[{GroupId=$SGN,Description=from nlb}]" \
  --query "SecurityGroupRules[].[SecurityGroupRuleId,FromPort,ReferencedGroupInfo.GroupId]" --output text

# Target group TCP, nhưng health check vẫn hỏi HTTP /health
aws elbv2 create-target-group --name todo-api-nlb-tg --protocol TCP --port 8000 --vpc-id $VPC \
  --health-check-protocol HTTP --health-check-path /health --health-check-interval-seconds 10 \
  --healthy-threshold-count 2 --unhealthy-threshold-count 2 \
  --query "TargetGroups[0].[TargetGroupName,Protocol,Port,HealthCheckProtocol,HealthCheckPath]" --output text
TGN=$(aws elbv2 describe-target-groups --names todo-api-nlb-tg --query "TargetGroups[0].TargetGroupArn" --output text)
aws elbv2 register-targets --target-group-arn $TGN --targets Id=$IA Id=$IB

aws elbv2 create-load-balancer --name todo-nlb --type network --scheme internet-facing \
  --subnets $PUB_A $PUB_B --security-groups $SGN \
  --query "LoadBalancers[0].[DNSName,State.Code,Type]" --output text
NLB=$(aws elbv2 describe-load-balancers --names todo-nlb --query "LoadBalancers[0].LoadBalancerArn" --output text)
NDNS=$(aws elbv2 describe-load-balancers --names todo-nlb --query "LoadBalancers[0].DNSName" --output text)
aws elbv2 create-listener --load-balancer-arn $NLB --protocol TCP --port 80 \
  --default-actions Type=forward,TargetGroupArn=$TGN \
  --query "Listeners[0].[Protocol,Port]" --output text
```

```
sg-078a54736ee5deeac
80	0.0.0.0/0
sgr-011397df7852191dc	8000	sg-078a54736ee5deeac
todo-api-nlb-tg	TCP	8000	HTTP	/health
todo-nlb-ca51d62829b67546.elb.ap-southeast-1.amazonaws.com	provisioning	network
TCP	80
```

NLB mất khoảng **2 phút 30 giây** để `active`. Ngay sau đó `dig` tên NLB chỉ trả **một** IP (node AZ a); vài phút sau mới đủ hai IP, khớp với hai network interface ở mục 5.2. Đừng kết luận "NLB chỉ có một AZ" khi vừa tạo xong.

App chỉ trả `version` và `host`, không trả IP người gọi, nên bài này không kiểm chứng được việc NLB giữ IP nguồn. Nếu app của bạn cần IP thật của client qua NLB, ghi `self.client_address` ra log và so với IP của bạn.

#### 7. Gateway Load Balancer

GWLB không dùng để phục vụ app. Nó dùng để **đưa toàn bộ traffic đi qua một dàn thiết bị bảo mật** (firewall, IDS/IPS, lọc URL của các hãng như Palo Alto, Fortinet, Check Point) mà ứng dụng không cần biết:

![How Gateway Load Balancers work: 1. client gửi request tới ứng dụng; 2. GWLB nhận request dựa trên route table của VPC, Internet Gateway hoặc Transit Gateway; 3. GWLB gửi tới target group gồm dàn thiết bị ảo (firewall, deep packet inspection, lọc URL); 4. thiết bị xử lý rồi trả lại GWLB hoặc huỷ gói tin, hoạt động như "bump-in-the-wire" giữa nguồn và đích; 5. GWLB chuyển traffic tới đích. Sơ đồ bên phải: người dùng → GWLB → các thiết bị → máy đích]({{ site.baseurl }}/assets/images/post_240/console-07-gwlb-how.jpg)

Những gì cần nhớ:

- GWLB làm việc ở **tầng 3** (gói tin IP), nghe **mọi cổng, mọi giao thức**, bọc gói tin bằng **GENEVE** (UDP 6081) khi gửi tới thiết bị.
- Traffic được dẫn vào GWLB bằng **route table**: route trỏ tới một **Gateway Load Balancer endpoint** (một loại VPC endpoint), thường đặt ở VPC riêng dành cho kiểm tra bảo mật.
- Bài này **không tạo** GWLB: cần thiết bị hỗ trợ GENEVE, thường là AMI trả phí trên Marketplace. Với firewall của chính AWS thì dùng **AWS Network Firewall** (Bài 37).

#### 8. Làm bằng Terraform

Thêm ba file vào stack `infra/alb` của Bài 16: `v2.tf` (nhóm v2), `rules.tf` (năm rule), `nlb.tf` (NLB). `variables.tf` thêm hai biến:

```hcl
variable "v1_weight" {
  description = "Phần trăm request /api/* đi v1, còn lại đi v2"
  type        = number
  default     = 80
  validation {
    condition     = var.v1_weight >= 0 && var.v1_weight <= 100
    error_message = "v1_weight phải trong khoảng 0-100."
  }
}

variable "nlb_cross_zone" {
  description = "Bật cross-zone cho NLB"
  type        = bool
  default     = true
}
```

<details markdown="1">
<summary><code>v2.tf</code></summary>

```hcl
# Nhóm máy v2: cùng code, chỉ khác APP_VERSION
resource "aws_instance" "api_v2" {
  for_each = local.azs

  ami                         = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type               = "t4g.micro"
  subnet_id                   = data.aws_subnet.private[each.key].id
  vpc_security_group_ids      = [aws_security_group.app.id]
  associate_public_ip_address = false

  user_data = templatefile("${path.module}/userdata.sh.tftpl", {
    app_py      = file("${path.module}/../../api/app.py")
    app_version = "v2"
  })
  user_data_replace_on_change = true

  metadata_options {
    http_tokens = "required"
  }

  tags = { Name = "todo-api-v2-tf-${each.key}" }
}

resource "aws_lb_target_group" "api_v2" {
  name                 = "todo-api-v2-tf-tg"
  port                 = 8000
  protocol             = "HTTP"
  vpc_id               = data.aws_vpc.main.id
  deregistration_delay = 30

  health_check {
    path                = "/health"
    interval            = 10
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }

  # Sticky theo máy: cookie AWSALB, giữ 5 phút
  stickiness {
    type            = "lb_cookie"
    cookie_duration = 300
    enabled         = true
  }
}

resource "aws_lb_target_group_attachment" "api_v2" {
  for_each         = aws_instance.api_v2
  target_group_arn = aws_lb_target_group.api_v2.arn
  target_id        = each.value.id
  port             = 8000
}
```
</details>

`rules.tf`:

```hcl
# Priority nhỏ được xét trước. Rule đầu tiên khớp thì dừng.

resource "aws_lb_listener_rule" "admin_block" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 10

  condition {
    path_pattern { values = ["/admin", "/admin/*"] }
  }

  action {
    type = "fixed-response"
    fixed_response {
      status_code  = "403"
      content_type = "text/plain"
      message_body = "admin is not public"
    }
  }
}

resource "aws_lb_listener_rule" "v2_host" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 20

  condition {
    host_header { values = ["v2.todo.test"] }
  }

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api_v2.arn
  }
}

resource "aws_lb_listener_rule" "canary_header" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 30

  condition {
    http_header {
      http_header_name = "X-Canary"
      values           = ["1"]
    }
  }

  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.api_v2.arn
  }
}

resource "aws_lb_listener_rule" "docs_redirect" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 40

  condition {
    path_pattern { values = ["/docs"] }
  }

  action {
    type = "redirect"
    redirect {
      protocol    = "HTTPS"
      host        = "docs.aws.amazon.com"
      port        = "443"
      path        = "/elasticloadbalancing/latest/application/introduction.html"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_lb_listener_rule" "api_weighted" {
  listener_arn = aws_lb_listener.http.arn
  priority     = 50

  condition {
    path_pattern { values = ["/api/*"] }
  }

  action {
    type = "forward"
    forward {
      target_group {
        arn    = aws_lb_target_group.api.arn
        weight = var.v1_weight
      }
      target_group {
        arn    = aws_lb_target_group.api_v2.arn
        weight = 100 - var.v1_weight
      }
      # Bắt buộc bật khi target group v2 có stickiness riêng
      stickiness {
        enabled  = true
        duration = 300
      }
    }
  }
}
```

<details markdown="1">
<summary><code>nlb.tf</code></summary>

```hcl
# NLB có Security Group: chỉ gắn được lúc tạo
resource "aws_security_group" "nlb" {
  name        = "todo-nlb-tf-sg"
  description = "NLB: TCP 80 from anywhere"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-nlb-tf-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "nlb_tcp80" {
  security_group_id = aws_security_group.nlb.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "nlb_to_app" {
  security_group_id            = aws_security_group.nlb.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
  referenced_security_group_id = aws_security_group.app.id
}

# Máy app nhận thêm cổng 8000 từ SG của NLB
resource "aws_vpc_security_group_ingress_rule" "app_from_nlb" {
  security_group_id            = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
  referenced_security_group_id = aws_security_group.nlb.id
}

resource "aws_lb_target_group" "nlb" {
  name     = "todo-api-nlb-tf-tg"
  port     = 8000
  protocol = "TCP"
  vpc_id   = data.aws_vpc.main.id

  # Listener là TCP nhưng health check vẫn hỏi HTTP /health được
  health_check {
    protocol            = "HTTP"
    path                = "/health"
    interval            = 10
    healthy_threshold   = 2
    unhealthy_threshold = 2
  }
}

resource "aws_lb_target_group_attachment" "nlb" {
  for_each         = aws_instance.api
  target_group_arn = aws_lb_target_group.nlb.arn
  target_id        = each.value.id
  port             = 8000
}

resource "aws_lb" "nlb" {
  name               = "todo-nlb-tf"
  load_balancer_type = "network"
  internal           = false
  subnets            = [for s in data.aws_subnet.public : s.id]
  security_groups    = [aws_security_group.nlb.id]

  # NLB mặc định tắt cross-zone
  enable_cross_zone_load_balancing = var.nlb_cross_zone
}

resource "aws_lb_listener" "nlb_tcp" {
  load_balancer_arn = aws_lb.nlb.arn
  port              = 80
  protocol          = "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.nlb.arn
  }
}
```
</details>

`outputs.tf` thêm `output "nlb_dns_name" { value = aws_lb.nlb.dns_name }`.

| Resource / tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `aws_lb_listener_rule.priority` | Thứ tự xét | 10, 20, 30, 40, 50 | Chừa khoảng cách để chèn rule |
| `condition { path_pattern / host_header / http_header }` | Điều kiện, mục 1.1 | Như mục 1.5 | |
| `path_pattern = ["/admin", "/admin/*"]` | Hai giá trị, khớp một là đủ | Thay cho `/admin*` của console | Để không chặn nhầm `/administrator` |
| `action.redirect` | Không ghi `query` thì mặc định là `#{query}` | | |
| `forward { target_group { weight } }` | Chia theo trọng số | `var.v1_weight` | Đổi biến để chuyển dần sang v2 |
| `forward { stickiness }` | Group stickiness (`AWSALBTG`) | Bật, 300 giây | Bắt buộc khi target group bên trong có sticky |
| `aws_lb_target_group.stickiness` | Target stickiness (`AWSALB`) | `lb_cookie`, 300 giây | `app_cookie` khi dựa vào cookie của app |
| `aws_lb.load_balancer_type = "network"` | NLB | | |
| `enable_cross_zone_load_balancing` | Cross-zone của NLB | `true` | Tắt nếu muốn traffic ở lại trong AZ và tránh phí truyền dữ liệu giữa AZ |
| `aws_lb.security_groups` (NLB) | SG của NLB | Có | Đừng bỏ: không thêm được sau |

Chạy:

```bash
cd infra/alb
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Kết quả apply (rút gọn)</summary>

```
Plan: 19 to add, 0 to change, 0 to destroy.

aws_lb_listener_rule.admin_block: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/9fb86a5f22934589]
aws_lb_listener_rule.docs_redirect: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener-rule/app/todo-alb-tf/75210628f960d7a7/a4fe5d2be3798339/ce950207bed327c4]
aws_lb_target_group.nlb: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-nlb-tf-tg/2abf2626a2930fc5]
aws_lb_target_group.api_v2: Creation complete after 1s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:targetgroup/todo-api-v2-tf-tg/51343d7808957c88]
aws_lb_listener_rule.v2_host: Creation complete after 1s [id=…/6672b4b48b906d39]
aws_lb_listener_rule.canary_header: Creation complete after 1s [id=…/2fe1a032f1bfb7b1]
aws_lb_listener_rule.api_weighted: Creation complete after 1s [id=…/7ab822b14234c584]
aws_security_group.nlb: Creation complete after 2s [id=sg-0c26249e8d36b49bb]
aws_instance.api_v2["b"]: Creation complete after 13s [id=i-0a78d12300733005b]
aws_instance.api_v2["a"]: Creation complete after 14s [id=i-068444df155265ae9]
aws_lb.nlb: Creation complete after 2m43s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:loadbalancer/net/todo-nlb-tf/7999be975178ee07]
aws_lb_listener.nlb_tcp: Creation complete after 0s [id=arn:aws:elasticloadbalancing:ap-southeast-1:111122223333:listener/net/todo-nlb-tf/7999be975178ee07/60e1e78c6cd8a63d]
Apply complete! Resources: 19 added, 0 changed, 0 destroyed.
```
</details>

Thử:

```bash
U=$(terraform output -raw api_url); N=http://$(terraform output -raw nlb_dns_name)
curl -s -o /dev/null -w '/admin/x %{http_code}\n' $U/admin/x; curl -s -o /dev/null -w '/administrator %{http_code}\n' $U/administrator
curl -s -H 'Host: v2.todo.test' $U/api/info; echo
curl -s -H 'X-Canary: 1' $U/api/info; echo
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $U/docs
for i in $(seq 1 200); do curl -s $U/api/info | jq -r .version; done | sort | uniq -c
for i in $(seq 1 10); do curl -s $N/api/info | jq -r .host; done | sort | uniq -c
```

```
/admin/x 403
/administrator 404
{"version": "v2", "host": "ip-10-0-11-150.ap-southeast-1.compute.internal"}
{"version": "v2", "host": "ip-10-0-10-187.ap-southeast-1.compute.internal"}
301 https://docs.aws.amazon.com:443/elasticloadbalancing/latest/application/introduction.html
 156 v1
  44 v2
   4 ip-10-0-10-54.ap-southeast-1.compute.internal
   6 ip-10-0-11-243.ap-southeast-1.compute.internal
```

`/administrator` giờ tới app (404) thay vì bị chặn nhầm. NLB có cross-zone chia cho cả hai AZ.

Chuyển hẳn sang v2 chỉ bằng một biến:

```bash
terraform apply -var v1_weight=0
for i in $(seq 1 20); do curl -s $U/api/info | jq -r .version; done | sort | uniq -c
```

```
  # aws_lb_listener_rule.api_weighted will be updated in-place
  ~ resource "aws_lb_listener_rule" "api_weighted" {
      ~ action {
          ~ forward {
                  - weight = 80 -> null
                  - weight = 20 -> null
                  + weight = 0
                  + weight = 100
Plan: 0 to add, 1 to change, 0 to destroy.
aws_lb_listener_rule.api_weighted: Modifications complete after 1s
Apply complete! Resources: 0 added, 1 changed, 0 destroyed.
  17 v1
   3 v2
```

Vẫn **17 v1**, dù AWS đã lưu trọng số 0/100. Gọi lại theo từng khoảng 15 giây:

```
after 15s:   20 v2
after 30s:   20 v2
after 45s:   20 v2
```

Thay đổi rule cần **vài giây tới chục giây** để tới mọi node. Trong quy trình deploy, hãy chờ một lúc rồi mới đo kết quả, đừng vội kết luận "đổi trọng số không có tác dụng" ngay sau `apply`.

#### 9. Kiểm tra: rule có đi đúng đường

##### 9.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Thứ tự rule | `aws elbv2 describe-rules --listener-arn $LST --query "Rules[].[Priority,Conditions[0].Field,Actions[0].Type]" --output table` | Rule cụ thể (path hẹp, host) có priority **nhỏ hơn** rule chung (`/api/*`) |
| Trọng số | `describe-rules`, trường `Actions[0].ForwardConfig.TargetGroups[].Weight` | Đúng tỉ lệ mong muốn |
| Sticky | `describe-target-group-attributes` (các khoá `stickiness.*`) và `describe-rules` (trường `TargetGroupStickinessConfig`) | Bật ở cả hai mức nếu target group nằm trong rule có trọng số |
| Cross-zone của NLB | `describe-load-balancer-attributes`, khoá `load_balancing.cross_zone.enabled` | Đúng lựa chọn của bạn (mặc định `false`) |

##### 9.2. Hỏi AWS

| Kiểm tra | Nơi xem | Kết quả đúng |
|---|---|---|
| Request rơi vào rule nào | Console: **Resource map** của ALB (Bài 16, mục 4.3) | Mỗi rule nối đúng target group |
| Traffic của từng target group | **CloudWatch → ApplicationELB → Per AppELB, per TG Metrics → RequestCountPerTarget** | v2 nhận khoảng phần trăm đã đặt |
| Lỗi của bản mới | `HTTPCode_Target_5XX_Count` theo target group v2 | Không cao hơn v1. Cao thì đưa trọng số v2 về 0 |

##### 9.3. Thử thật

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Rule chặn | `curl $U/admin/x`, `$U/administrator` | 403, 404 | Mẫu glob quá rộng; sai hoa thường |
| Host, header | `curl -H 'Host: …'`, `-H 'X-Canary: 1'` | 10/10 v2 | Priority của rule chung nhỏ hơn rule cụ thể |
| Trọng số | 200 request đếm version | Gần tỉ lệ đặt | Vừa đổi xong: chờ vài giây; group stickiness giữ client cũ |
| Sticky | `curl -c` rồi `-b` | 10/10 cùng máy | Client không gửi lại cookie; sticky chưa bật ở target group |
| Cross-zone | `curl --resolve` vào từng node | Có máy ở cả hai AZ | Cross-zone đang tắt (NLB mặc định) |

#### Dọn tài nguyên

**Phần CLI** (mục 1–6): NLB, rule, nhóm v2:

```bash
aws elbv2 delete-load-balancer --load-balancer-arn $NLB && aws elbv2 wait load-balancers-deleted --load-balancer-arns $NLB
aws elbv2 delete-target-group --target-group-arn $TGN && echo OK
aws ec2 revoke-security-group-ingress --group-id $SGAPP --security-group-rule-ids sgr-011397df7852191dc --query Return
# mọi rule trừ rule mặc định, gồm cả rule 10 tạo trên console
for R in $(aws elbv2 describe-rules --listener-arn $LST --query "Rules[?!IsDefault].RuleArn" --output text); do
  aws elbv2 delete-rule --rule-arn $R && echo "deleted rule ${R##*/}"
done
aws ec2 terminate-instances --instance-ids $V2A $V2B --query "TerminatingInstances[].[InstanceId,CurrentState.Name]" --output text
aws elbv2 delete-target-group --target-group-arn $TG2 && echo OK
aws ec2 delete-security-group --group-id $SGN --output text
```

```
OK
true
deleted rule 5137bfe186f9e41b
deleted rule 75774ea20d613b6d
deleted rule 8f302f36b59a0c6a
deleted rule 5b5b34ebeed37b33
deleted rule e229f74de2294e4a
i-089c9053755a7669c	shutting-down
i-030a881277620042a	shutting-down
OK

aws: [ERROR]: An error occurred (DependencyViolation) when calling the DeleteSecurityGroup operation: resource sg-078a54736ee5deeac has a dependent object
```

SG của NLB vẫn bị network interface của NLB giữ dù NLB đã xoá. Thử lại sau khoảng 20 giây thì được:

```
sg-078a54736ee5deeac	True
```

**Stack `infra/alb`**: Bài 18 dựng stack mới có Auto Scaling Group, nên xoá hẳn stack này:

```bash
cd infra/alb && terraform destroy
```

```
Destroy complete! Resources: 32 destroyed.
```

Kiểm tra lần cuối:

```bash
aws elbv2 describe-load-balancers --query "length(LoadBalancers)"
aws elbv2 describe-target-groups --query "length(TargetGroups)"
aws ec2 describe-instances --filters Name=instance-state-name,Values=pending,running,stopping,stopped --query "length(Reservations)"
aws ec2 describe-security-groups --filters Name=vpc-id,Values=$VPC --query "SecurityGroups[].GroupName" --output text
aws ec2 describe-addresses --query "length(Addresses)"
```

```
0
0
0
default
0
```

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| NLB, target group NLB, SG NLB, rule, nhóm v2 làm bằng CLI | Đã xoá | NLB và máy: có |
| Stack `infra/alb` (ALB, NLB, 4 máy, 3 target group, 5 rule) | Đã destroy | Có, khoảng 0,1 USD/giờ |
| Stack `network` | Giữ | Không |

#### Tóm tắt

- **Listener rule** xét theo **priority nhỏ trước**, khớp rule đầu tiên thì dừng. Điều kiện: host, path, query string, method, header, source IP. Hành động: **forward** (một hoặc nhiều target group), **redirect**, **fixed response**.
- Path so **phân biệt hoa thường** và glob `/admin*` khớp cả `/administrator`. Rule ở load balancer không thay được kiểm tra quyền trong app.
- **Weighted target group** chia traffic giữa v1 và v2 theo trọng số, đổi có hiệu lực sau vài giây, hợp cho canary và blue/green.
- **Sticky session** có hai mức: máy (`AWSALB`, thuộc tính target group) và target group (`AWSALBTG`, trong hành động forward). Target nằm trong rule có trọng số thì phải bật mức target group trước. Sticky dựa vào client gửi lại cookie; là cách chữa tạm, app stateless vẫn tốt hơn.
- Thuật toán: **round robin** (mặc định), **least outstanding requests** (request nặng nhẹ khác nhau), **weighted random** + anomaly mitigation.
- **Cross-zone**: ALB luôn bật (tắt được theo target group), NLB và GWLB mặc định **tắt** và bật thì tính phí giữa AZ. Tắt mà số máy giữa các AZ lệch thì tải lệch.
- **NLB**: tầng 4, TCP/UDP/TLS, **IP cố định mỗi AZ** (gắn được Elastic IP), tối thiểu một AZ, SG chỉ gắn được lúc tạo, target có thể là ALB.
- **GWLB**: tầng 3, GENEVE cổng 6081, đưa traffic qua dàn firewall/IDS của bên thứ ba bằng route table và GWLB endpoint.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Route `/api/*` và `/images/*` tới hai nhóm máy" | ALB, **path-based routing** |
| "Một ALB cho nhiều tên miền: `app.example.com`, `admin.example.com`" | ALB, **host-based routing** |
| "Thử bản mới với 10% người dùng" | **Weighted target groups** (canary) |
| "Chuyển HTTP sang HTTPS" | Listener HTTP:80 với hành động **redirect** sang HTTPS:443 |
| "Trả trang bảo trì mà không cần máy" | Hành động **fixed response** |
| "Người dùng phải ở lại cùng máy trong suốt phiên" | **Sticky session** (cookie `AWSALB`); tốt hơn: session ở ElastiCache/DynamoDB |
| "Tải lệch giữa các máy ở các AZ có số máy khác nhau" | Bật **cross-zone load balancing** |
| "Giao thức TCP/UDP, game, IoT, hàng triệu request mỗi giây" | **NLB** |
| "Đối tác cần whitelist một IP cố định" | **NLB với Elastic IP** (hoặc Global Accelerator) |
| "Vừa cần IP tĩnh vừa cần route theo path" | **NLB đứng trước ALB** (target kiểu ALB) |
| "Đưa mọi traffic qua firewall của bên thứ ba, trong suốt với app" | **GWLB** + GWLB endpoint, GENEVE cổng 6081 |
| "Request nặng nhẹ khác nhau, một máy bị dồn" | Thuật toán **least outstanding requests** |

#### Câu hỏi ôn tập

**Câu 1.** Một ALB có hai rule: rule priority 10 chuyển `path /api/*` tới target group A; rule priority 20 chuyển `host api-v2.example.com` tới target group B. Request `GET https://api-v2.example.com/api/todos` đi đâu?

- A. Target group B, vì host cụ thể hơn path.
- B. Target group A, vì rule priority 10 được xét trước và đã khớp.
- C. Chia đều cho A và B.
- D. Hành động mặc định.

<details markdown="1">
<summary>Đáp án</summary>

**B.** ALB không so "rule nào cụ thể hơn", chỉ xét theo priority và dừng ở rule đầu tiên khớp. Muốn host `api-v2` luôn đi B thì đặt rule host **nhỏ hơn** 10, hoặc thêm điều kiện host vào rule path.
</details>

**Câu 2.** Đội phát triển muốn chuyển dần 10%, rồi 50%, rồi 100% người dùng sang bản mới, có thể quay lại ngay khi có lỗi, không phụ thuộc cache DNS. Cách nào phù hợp nhất?

- A. Route 53 weighted record trỏ tới hai ALB.
- B. Một ALB, hành động forward với hai target group có trọng số.
- C. Tạo ALB mới và đổi bản ghi DNS.
- D. Bật sticky session.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đổi trọng số trên ALB có hiệu lực sau vài giây (lab mục 8 đo được dưới 15 giây), không ai bị cache DNS giữ lại. A cũng chia theo tỉ lệ được nhưng chịu TTL và cache DNS của client. C chuyển một lần chứ không chuyển dần. D không chia traffic.
</details>

**Câu 3.** Một ứng dụng cũ lưu giỏ hàng trong bộ nhớ máy, chưa sửa được ngay. Sau khi đặt sau ALB, người dùng bị mất giỏ hàng. Cách khắc phục nhanh nhất?

- A. Bật sticky session (load balancer generated cookie) trên target group.
- B. Bật cross-zone load balancing.
- C. Chuyển sang NLB.
- D. Đổi thuật toán sang least outstanding requests.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Cookie `AWSALB` giữ người dùng ở cùng máy, nên giỏ hàng còn. Lâu dài vẫn nên đưa session ra ElastiCache hay DynamoDB, vì khi máy hỏng thì giỏ hàng lưu trên máy đó cũng mất. B, C, D không giữ người dùng ở một máy.
</details>

**Câu 4.** Một NLB có 2 máy ở AZ a và 6 máy ở AZ b, cross-zone đang tắt. Hai máy ở AZ a luôn quá tải. Nguyên nhân và cách sửa?

- A. Health check sai; sửa đường dẫn health check.
- B. Mỗi node chỉ gửi cho máy cùng AZ, nên 2 máy ở AZ a chia nhau một nửa traffic; bật cross-zone hoặc cân bằng số máy giữa các AZ.
- C. NLB không hỗ trợ nhiều AZ; chuyển sang ALB.
- D. Thiếu sticky session.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Đúng như mục 5: tắt cross-zone thì mỗi AZ nhận phần của node AZ đó, dù số máy bao nhiêu. Bật cross-zone (chấp nhận phí truyền dữ liệu giữa AZ của NLB), hoặc để Auto Scaling giữ số máy đều giữa các AZ (Bài 18).
</details>

**Câu 5.** Một công ty phải cho mọi traffic vào VPC đi qua dàn firewall của một hãng bảo mật, chạy trên EC2, có thể scale và tự bỏ qua máy firewall hỏng. Chọn gì?

- A. Application Load Balancer trước dàn firewall.
- B. Gateway Load Balancer, với Gateway Load Balancer endpoint và route table dẫn traffic qua endpoint.
- C. Network Load Balancer với cross-zone.
- D. Security Group trên từng máy.

<details markdown="1">
<summary>Đáp án</summary>

**B.** GWLB làm đúng việc này: nhận mọi gói tin ở tầng 3, chuyển qua firewall bằng GENEVE, có health check và scale theo dàn máy.
 A, C dùng để phục vụ ứng dụng, không trong suốt với gói tin. D không phải firewall của bên thứ ba.
</details>

Bài 18 bỏ hẳn việc tạo máy bằng tay: **launch template** mô tả máy, **Auto Scaling Group** giữ đủ số máy, tự thay máy hỏng, tự đăng ký vào target group của ALB, và **instance refresh** để thay toàn bộ máy sang bản mới mà không gián đoạn.
