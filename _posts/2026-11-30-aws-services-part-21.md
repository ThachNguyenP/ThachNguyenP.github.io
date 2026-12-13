---
layout: post
title:  "244. AWS cho backend developer (Bài 21: Route 53 phần 2: health check và routing policy: weighted, latency, failover, geolocation)."
date:   2026-11-30 11:20:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, Route 53, DNS, Health Check, Failover, Routing Policy, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 21
---
Ở Bài 20, mỗi tên miền chỉ có đúng một câu trả lời: hỏi `api.example.com` thì lúc nào cũng nhận về ALB ở Singapore. Cách này đơn giản nhưng có hai điểm yếu. Thứ nhất, nếu cả region Singapore gặp sự cố, API ngừng hoạt động theo và không có chỗ nào để người dùng chuyển sang. Thứ hai, người dùng ở Mỹ hay châu Âu cũng phải gửi request đi nửa vòng trái đất tới Singapore, nên API chậm với họ dù hệ thống không có lỗi gì.

Cách giải quyết là chạy API ở nhiều nơi, và để DNS quyết định ai nên vào nơi nào. Bài này dựng thêm một bản API ở region **us-east-1** (Bắc Virginia, Mỹ), rồi dùng **routing policy** của Route 53 để chọn đích theo nhiều cách: chia traffic theo tỉ lệ 80/20, đưa mỗi người dùng tới region nhanh nhất với họ, chọn đích theo quốc gia, và tự chuyển sang bản dự phòng khi bản chính gặp sự cố. Để làm được việc cuối, Route 53 cần biết đích nào còn sống, và đó là việc của **health check**.

> **Trong bài này**
> - **Bạn sẽ làm được:** tạo **health check** trên console và CLI, rồi đọc kết quả mà từng điểm kiểm tra trên thế giới gửi về; tạo các bản ghi **weighted**, **latency**, **failover** và **geolocation**; giả lập người dùng ở 6 quốc gia bằng `dig +subnet` để xem mỗi người nhận câu trả lời nào; cố ý làm hỏng bản chính và đo xem Route 53 mất bao lâu để chuyển sang bản dự phòng; làm lại một phần bằng Terraform.
> - **Thời gian:** khoảng 60 phút.
> - **Chi phí:** khoảng **0,1 USD** nếu bạn xoá ngay sau khi xong. Gồm ALB và 2 máy ở Singapore (khoảng 0,057 USD/giờ, như Bài 18), 1 máy `t4g.micro` có IPv4 public ở us-east-1 (khoảng 0,013 USD/giờ), và 3 health check (mỗi cái khoảng 0,50 USD/tháng, tính theo thời gian dùng thực tế).
> - **Cần có:** hosted zone của Bài 20. Bài này **không** bắt buộc tên miền đã trỏ về Route 53, vì mọi phép thử đều hỏi thẳng name server của Route 53.
> - **Đề thi SAA-C03:** thuộc D2 (kiến trúc chịu lỗi, nhiều region) và D3. Đề hay hỏi nên chọn routing policy nào cho mô hình active-passive, cho yêu cầu "người dùng gần region nào thì vào region đó", cho yêu cầu "người dùng ở châu Âu phải được phục vụ bởi server ở châu Âu", cho việc chia một phần nhỏ traffic khi thử bản mới; và cách làm health check cho tài nguyên nằm trong subnet private.

> **Thuật ngữ trong bài**
> - **Routing policy**: quy tắc Route 53 dùng để chọn câu trả lời khi có **nhiều bản ghi cùng tên và cùng loại**.
> - **Set identifier** (trên console gọi là Record ID): tên riêng của từng bản ghi trong một nhóm bản ghi cùng tên, ví dụ `sg-alb`, `us-ec2`. Nhờ nó, Route 53 phân biệt được các bản ghi trong nhóm.
> - **Health check**: Route 53 gửi request tới một đích từ nhiều nơi trên thế giới, đều đặn mỗi 30 giây, để biết đích đó còn hoạt động hay không.
> - **Checker**: một máy của Route 53 làm nhiệm vụ gửi các request kiểm tra đó.
> - **Active-passive**: mô hình có một bản chính nhận toàn bộ traffic, còn bản dự phòng chỉ nhận traffic khi bản chính hỏng. Ngược lại là **active-active**: mọi bản cùng nhận traffic một lúc.
> - **EDNS Client Subnet** (ECS): khi hỏi DNS, resolver gửi kèm một phần địa chỉ IP của người dùng (ví dụ ba số đầu, `/24`), để name server biết người dùng đang ở đâu mà trả lời cho phù hợp.

#### 1. Routing policy và health check

Phần này giới thiệu hai khái niệm chính của bài trước khi bắt tay vào làm. Routing policy trả lời câu hỏi "nên đưa người dùng tới đích nào", còn health check trả lời câu hỏi "đích nào còn dùng được". Hầu hết các policy đều cần health check, vì đưa người dùng tới một đích đã chết thì còn tệ hơn không có lựa chọn nào.

##### 1.1. Các routing policy

Khi tạo bản ghi trên console, ô **Routing policy** có 9 lựa chọn. Ở Bài 20, ta chỉ dùng lựa chọn mặc định là Simple:

![Danh sách routing policy: Simple, Weighted, Geolocation, Latency, Failover, Multivalue answer, IP-based, Geoproximity, AZ affinity]({{ site.baseurl }}/assets/images/post_244/console-04-routing-policies.jpg)

Mỗi policy chọn câu trả lời theo một cách khác nhau và hợp với một tình huống khác nhau. Cột "Lab" cho biết policy nào được làm thật trong bài, và ở mục nào:

| Policy | Route 53 trả lời bằng | Dùng khi | Lab |
|---|---|---|---|
| **Simple** | Bản ghi duy nhất của tên đó (có thể chứa nhiều IP) | Chỉ có một đích | Bài 20 |
| **Weighted** | Một bản ghi, chọn ngẫu nhiên theo trọng số | Chia traffic giữa hai phiên bản, ví dụ thử bản mới với 10% người dùng, hay chuyển dần sang hệ thống mới | Mục 4 |
| **Latency** | Bản ghi ở region có độ trễ thấp nhất tới người dùng | Chạy ở nhiều region và muốn mỗi người dùng được phục vụ nhanh nhất | Mục 5 |
| **Failover** | Bản ghi PRIMARY nếu nó healthy, nếu không thì bản ghi SECONDARY | Mô hình active-passive, hay chuyển sang trang bảo trì khi hệ thống chính hỏng | Mục 6 |
| **Geolocation** | Bản ghi khớp với quốc gia hay châu lục của người dùng | Luật bắt dữ liệu ở lại trong một nước, nội dung theo ngôn ngữ, chặn một số vùng | Mục 7 |
| **Geoproximity** | Đích gần người dùng nhất về địa lý, có thể "kéo" vùng phục vụ của một đích rộng ra hay hẹp lại (gọi là bias) | Muốn dời bớt traffic từ region này sang region lân cận | Chỉ giới thiệu |
| **IP-based** | Đích ứng với dải IP của người dùng, theo danh sách dải IP bạn tự khai báo (CIDR collection) | Bạn biết rõ người dùng của nhà mạng nào nên vào đích nào | Chỉ giới thiệu |
| **Multivalue answer** | Tối đa 8 bản ghi đang healthy, chọn ngẫu nhiên | Chia tải đơn giản ở phía client mà vẫn loại được IP đã chết | Chỉ giới thiệu |
| **AZ affinity** | | Mới xuất hiện trên console, bài này không đi sâu | |

Có một luật chung cho mọi policy trừ Simple: các bản ghi cùng tên, cùng loại phải dùng **cùng một policy**, và mỗi bản ghi phải có một **set identifier** riêng. Ví dụ, ở mục 4 tên `w.example.com` sẽ có hai bản ghi weighted, một tên `sg-alb` trỏ tới ALB và một tên `us-ec2` trỏ tới máy ở Mỹ. Simple thì khác, mỗi tên chỉ có đúng một bản ghi.

##### 1.2. Health check làm việc thế nào

Health check của Route 53 giống health check của target group mà bạn đã gặp ở Bài 16, nhưng chạy ở quy mô toàn cầu. Cách nó làm việc như sau:

- Route 53 đặt các **checker** ở 8 region trên thế giới: Bắc Virginia, Bắc California, Oregon, Ireland, Tokyo, Singapore, Sydney và São Paulo. Trong lab, mỗi region có 2 checker, tổng cộng 16 checker cùng kiểm tra một đích.
- Mỗi checker gửi request tới đích mỗi **30 giây** (hoặc 10 giây nếu bạn chọn chế độ Fast, tính thêm tiền). Với health check kiểu HTTP, đích phải trả về mã **2xx hoặc 3xx** thì mới được tính là thành công.
- Khi một checker thấy đích hỏng **3 lần liên tiếp** (con số này gọi là failure threshold), checker đó báo đích hỏng.
- Route 53 coi đích là **healthy nếu hơn 18% số checker** báo healthy. Ngưỡng thấp này có lý do: một vài checker ở xa có thể gặp lỗi mạng tạm thời, và Route 53 không muốn vì thế mà coi một đích đang chạy tốt là hỏng.

Vì checker nằm ngoài internet, đích phải **cho phép internet truy cập** (qua Security Group hay firewall). Điều này dẫn tới một vấn đề: đích nằm trong subnet private, như máy chạy API của ta, thì checker không gọi tới được. Mục 3.3 sẽ bàn cách xử lý.

#### 2. Chuẩn bị: hai đích ở hai region

Muốn có gì để chọn thì phải có ít nhất hai đích. Đích thứ nhất là ALB ở Singapore mà ta đã có từ các bài trước. Đích thứ hai là một bản API mới ở us-east-1, đặt xa Singapore để sự khác biệt về vị trí thể hiện rõ trong các phép thử.

##### 2.1. Đích 1: ALB ở Singapore

Dùng lại stack `infra/asg` của Bài 18–19, đang chạy app phiên bản `v2`. Nếu bạn đã xoá nó ở cuối Bài 20 thì apply lại:

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
terraform -chdir=infra/asg apply
```

```
Apply complete! Resources: 15 added, 0 changed, 0 destroyed.

Outputs:

api_url = "http://todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com"
```

##### 2.2. Đích 2: một máy ở us-east-1

Đích thứ hai được dựng bằng một stack mới tên `infra/edge-us`. Stack này chỉ có một máy `t4g.micro` chạy **đúng app và user data của Bài 13**, có IP public và mở cổng 8000 ra internet. Ta cố ý không đặt ALB phía trước, vì hai lý do: để rẻ, và để thấy health check của Route 53 trỏ thẳng vào một địa chỉ IP trông như thế nào. Biến `APP_VERSION` của máy này được đặt là `us-east-1`, nên khi gọi `/api/info`, câu trả lời sẽ cho biết request vừa được phục vụ ở đâu.

Các file `versions.tf`, `providers.tf` và `userdata.sh.tftpl` chép nguyên từ `infra/asg`. File `variables.tf` đổi region mặc định sang us-east-1:

```hcl
variable "region" {
  type    = string
  default = "us-east-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "app_version" {
  description = "Giá trị APP_VERSION, để biết câu trả lời đến từ máy nào"
  type        = string
  default     = "us-east-1"
}
```

File `main.tf` tạo máy, Security Group mở cổng 8000, và một default subnet (lý do giải thích ngay bên dưới):

<details markdown="1">
<summary><code>main.tf</code></summary>

```hcl
# Một máy chạy todo API ở us-east-1, đứng thẳng ngoài Internet (không ALB),
# làm đích thứ hai cho các routing policy của Route 53.
data "aws_vpc" "default" {
  default = true
}

data "aws_ssm_parameter" "al2023_arm" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64"
}

# Default VPC ở us-east-1 của tài khoản lab không còn subnet nào: tạo lại một
# default subnet (có public IP sẵn). force_destroy để destroy xoá luôn subnet này.
resource "aws_default_subnet" "a" {
  availability_zone = "us-east-1a"
  force_destroy     = true
}

resource "aws_security_group" "api" {
  name        = "todo-edge-us-sg"
  description = "todo API port 8000 from the Internet (Route 53 health checkers)"
  vpc_id      = data.aws_vpc.default.id
  tags        = { Name = "todo-edge-us-sg" }
}

resource "aws_vpc_security_group_ingress_rule" "api" {
  security_group_id = aws_security_group.api.id
  ip_protocol       = "tcp"
  from_port         = 8000
  to_port           = 8000
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.api.id
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_instance" "api" {
  ami                         = data.aws_ssm_parameter.al2023_arm.insecure_value
  instance_type               = "t4g.micro"
  subnet_id                   = aws_default_subnet.a.id
  vpc_security_group_ids      = [aws_security_group.api.id]
  associate_public_ip_address = true

  user_data = templatefile("${path.module}/userdata.sh.tftpl", {
    app_py      = file("${path.module}/../../api/app.py")
    app_version = var.app_version
  })

  metadata_options {
    http_tokens = "required"
  }

  tags = { Name = "todo-edge-us" }
}
```
</details>

File `outputs.tf` xuất IP public và URL của API, để các bước sau dùng:

```hcl
output "public_ip" { value = aws_instance.api.public_ip }
output "api_url" { value = "http://${aws_instance.api.public_ip}:8000" }
```

Phiên bản đầu tiên của tôi không có khối `aws_default_subnet`, và lần apply đầu báo lỗi:

```
Error: creating EC2 Instance: operation error EC2: RunInstances, https response error StatusCode: 400, RequestID: 050807a3-b050-4ea3-b86d-6d857ffa48f4, api error MissingInput: No subnets found for the default VPC 'vpc-882798f2'. Please specify a subnet.
```

Lỗi này nói rằng default VPC ở us-east-1 của tài khoản lab không còn subnet nào (chúng đã bị xoá từ trước), nên AWS không biết đặt máy vào đâu. Tài nguyên `aws_default_subnet` giải quyết việc này: nó tạo lại default subnet cho một AZ, hoặc nếu subnet đó vẫn còn thì chỉ "nhận quản lý" subnet có sẵn. Bình thường, khi `terraform destroy`, Terraform **không xoá** default subnet (vì nó là của AWS cấp sẵn); đặt `force_destroy = true` để lúc dọn dẹp subnet vừa tạo cũng được xoá theo. Nếu tài khoản của bạn còn nguyên default subnet, bạn vẫn có thể giữ khối này, nó không gây hại gì.

Khởi tạo và apply stack:

```bash
terraform -chdir=infra/edge-us init
terraform -chdir=infra/edge-us apply
```

```
Apply complete! Resources: 2 added, 0 changed, 0 destroyed.

Outputs:

api_url = "http://23.22.x.x:8000"
public_ip = "23.22.x.x"
```

##### 2.3. Thử hai đích

Trước khi đưa hai đích vào DNS, hãy chắc cả hai đều trả lời được. Đặt vài biến dùng cho cả bài, rồi gọi `/api/info` ở từng đích:

```bash
ALB=$(terraform -chdir=infra/asg output -raw api_url | sed 's#http://##')
US=$(terraform -chdir=infra/edge-us output -raw public_ip)
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name example.com --query "HostedZones[0].Id" --output text | cut -d/ -f3)
curl -s http://$ALB/api/info; echo
curl -s http://$US:8000/api/info; echo
```

```
{"version": "v2", "host": "ip-10-0-11-176.ap-southeast-1.compute.internal"}
{"version": "us-east-1", "host": "ip-172-31-4-79.ec2.internal"}
```

Hai câu trả lời khác nhau rõ ràng: một bên là `v2` ở Singapore, một bên là `us-east-1`. Lưu ý máy ở us-east-1 cần khoảng 1 phút sau khi apply xong mới trả lời được, vì user data còn đang cài và khởi động app.

#### 3. Health check

Như mục 1.2 đã nói, routing policy chỉ an toàn khi Route 53 biết đích nào còn sống. Phần này tạo hai health check: một cho máy ở us-east-1 (tạo trên console để xem đủ các tuỳ chọn), một cho ALB ở Singapore (tạo bằng CLI).

##### 3.1. Trên console

Mở **Route 53 → Health checks → Create health check**. Đầu tiên, form hỏi bạn muốn kiểm tra loại tài nguyên nào. Ô **Resource** có 4 lựa chọn:

![Form Create health check: Name và bốn loại resource: Public endpoint, Private endpoint, Calculated health check, CloudWatch alarm]({{ site.baseurl }}/assets/images/post_244/console-01-create-hc-type.jpg)

Đặt tên `todo-edge-us`, chọn **Public endpoint** vì máy có IP public, rồi điền IP của máy us-east-1, cổng 8000 và đường dẫn `/health`. Sau đó mở phần **Advanced configuration** để xem các tuỳ chọn còn lại:

![Public endpoint theo IP: HTTP, 23.22.x.x:8000/health; Advanced configuration: Request interval 30 giây, Failure threshold 3]({{ site.baseurl }}/assets/images/post_244/console-02-create-hc-endpoint.jpg)

![Các tuỳ chọn còn lại: String matching, Latency graphs, Invert, Disable, 8 region của checker, Host name]({{ site.baseurl }}/assets/images/post_244/console-03-create-hc-advanced.jpg)

Phần lớn giá trị mặc định đã hợp lý. Bảng dưới giải thích từng ô và khi nào bạn nên đổi:

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Resource** | **Public endpoint**: gọi thẳng tới một IP hay tên miền. **Private endpoint** (mới): kiểm tra endpoint nằm trong VPC hay mạng nội bộ. **Calculated**: gộp kết quả của nhiều health check khác thành một. **CloudWatch alarm**: healthy hay unhealthy theo trạng thái của một alarm | Public endpoint | Khi đích nằm trong subnet private: dùng CloudWatch alarm (cách cũ, đề thi hay hỏi) hay Private endpoint |
| **Specify endpoint by** | Kiểm tra theo IP hay theo tên miền | IP address | Với ALB, CloudFront thì chọn theo tên miền, vì IP của chúng có thể đổi |
| **Protocol / IP / port / path** | Gửi request kiểu gì, tới đâu để kiểm tra | `HTTP`, `23.22.x.x:8000/health` | Chọn HTTPS khi app chỉ nghe HTTPS (tính thêm tiền) |
| **Request interval** | Mỗi checker gửi request bao lâu một lần | Standard (30 giây) | Cần phát hiện lỗi nhanh hơn: chọn Fast (10 giây), tính thêm tiền |
| **Failure threshold** | Bao nhiêu lần hỏng liên tiếp thì checker báo đích hỏng | 3 | Đặt thấp thì phát hiện nhanh hơn, nhưng dễ báo hỏng oan khi mạng chập chờn |
| **String matching** | Ngoài mã 2xx/3xx, đích còn phải trả về một chuỗi cụ thể trong 5120 byte đầu tiên | Tắt | Khi muốn chắc trang trả đúng nội dung, không chỉ trả mã 200 |
| **Latency graphs** | Vẽ đồ thị độ trễ đo từ các checker | Tắt | Khi muốn theo dõi độ trễ từ nhiều nơi trên thế giới |
| **Invert health check status** | Đảo ngược kết quả: healthy thành unhealthy và ngược lại | Tắt | Khi cần ép failover chuyển sang bản dự phòng để bảo trì bản chính |
| **Disable health check** | Ngừng kiểm tra; khi đó Route 53 luôn coi đích là **healthy** | Tắt | Khi muốn tạm ngừng mà không xoá health check |
| **Health checker regions** | Những region nào gửi checker | Cả 8 region | Có thể bớt, nhưng phải giữ tối thiểu 3 region |
| **Host name** | Giá trị header `Host` gửi kèm request | Để trống | Khi đích phục vụ nhiều tên miền trên cùng một IP |
| **Tags** | Nhãn | `Project = aws-lab` | |

Bấm **Create health check**. Một điểm khác với tài liệu cũ: form mới không còn bước tạo alarm báo tin khi health check hỏng. Nếu muốn nhận email khi đích chết, bạn tự tạo một CloudWatch alarm trên metric `HealthCheckStatus` của health check (Bài 19 đã làm quen với alarm).

##### 3.2. Bằng CLI

Health check thứ hai dành cho ALB ở Singapore. Có một khác biệt quan trọng so với cái đầu tiên: ta kiểm tra ALB theo **tên DNS** chứ không theo IP, vì IP của ALB có thể đổi bất cứ lúc nào (như đã thấy ở Bài 20). Cấu hình được viết trong file `hc-alb.json`:

```json
{
  "Type": "HTTP",
  "FullyQualifiedDomainName": "todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
  "Port": 80,
  "ResourcePath": "/health",
  "RequestInterval": 30,
  "FailureThreshold": 3
}
```

Tạo health check, gắn tag, và lưu ID của cả hai health check vào biến để dùng ở các mục sau:

```bash
HC_ALB=$(aws route53 create-health-check --caller-reference alb-$(date +%s) \
  --health-check-config file://hc-alb.json --query HealthCheck.Id --output text)
echo $HC_ALB
aws route53 change-tags-for-resource --resource-type healthcheck --resource-id $HC_ALB \
  --add-tags Key=Name,Value=todo-alb-sg Key=Project,Value=aws-lab
HC_US=25a268cf-4abd-5102-07ce-9aa04b91f1e4   # ID của health check tạo trên console
```

```
e9a268cf-8de0-5102-002c-008e883632fa
```

Tham số `--caller-reference` cần một chuỗi không trùng với lần gọi nào trước đó. Nó tồn tại để chống tạo trùng: nếu mạng chập chờn và bạn gọi lại lệnh với cùng chuỗi, Route 53 hiểu đây là cùng một yêu cầu và không tạo thêm health check thứ hai. Còn tên hiển thị trên console thì lấy từ tag `Name`, nên ta gắn tag ngay sau khi tạo.

Sau khoảng một phút, các checker đã gửi kết quả về. Lệnh dưới đây cho xem từng checker nói gì về ALB:

```bash
aws route53 get-health-check-status --health-check-id $HC_ALB \
  --query "HealthCheckObservations[].[Region,IPAddress,StatusReport.Status]" --output text
```

<details markdown="1">
<summary>16 dòng, 2 checker mỗi region</summary>

```
ap-northeast-1	15.177.42.107	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
ap-northeast-1	15.177.46.183	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
ap-southeast-1	15.177.50.179	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
ap-southeast-1	15.177.54.48	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
ap-southeast-2	15.177.58.153	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
ap-southeast-2	15.177.62.0	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
eu-west-1	15.177.34.21	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
eu-west-1	15.177.39.49	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
sa-east-1	15.177.26.16	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
sa-east-1	15.177.30.218	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
us-east-1	15.177.2.148	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
us-east-1	15.177.6.191	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
us-west-1	15.177.10.6	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
us-west-1	15.177.14.236	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
us-west-2	15.177.19.60	Success: HTTP Status Code 200, OK. Resolved IP: 47.131.x.x
us-west-2	15.177.22.62	Success: HTTP Status Code 200, OK. Resolved IP: 52.77.x.x
```
</details>

Cả 16 checker ở 8 region đều nhận mã 200. Có hai chi tiết đáng để ý trong kết quả:

- Mọi checker đều có IP dạng `15.177.x.x`. Nếu bạn không muốn mở cổng cho cả internet mà chỉ cho checker, AWS có công bố danh sách dải IP của chúng: tìm service `ROUTE53_HEALTHCHECKS` trong file `ip-ranges.json` của AWS.
- Cột `Resolved IP` cho thấy mỗi checker tự tra tên ALB rồi gọi vào một trong hai IP của nó. Kết quả là cả hai nút của ALB (ở hai AZ) đều được kiểm tra, điều mà health check theo một IP cố định không làm được.

##### 3.3. Đích trong subnet private thì sao

Máy chạy API của ta nằm trong subnet private (từ Bài 16), không có IP public, nên checker ngoài internet không gọi thẳng tới nó được. Đây là tình huống rất phổ biến trong thực tế, và có vài cách xử lý:

| Cách | Ý tưởng |
|---|---|
| Kiểm tra **ALB** đứng trước máy | Đây là cách bài này dùng. ALB nằm ở subnet public nên checker gọi được, còn bản thân ALB lại tự kiểm tra các máy phía sau nó |
| **CloudWatch alarm** | Tạo một alarm trên metric phản ánh sức khoẻ của app (ví dụ `HealthyHostCount` của target group, hay một metric riêng do app gửi lên), rồi tạo health check theo trạng thái của alarm đó |
| **Calculated** | Gộp nhiều health check con thành một, ví dụ coi là healthy khi ít nhất 2 trong 3 thành phần healthy |
| **Private endpoint** (mới trên console) | Kiểm tra trực tiếp endpoint nằm trong VPC; bài này không thử |

#### 4. Weighted: chia 80/20

Policy đầu tiên ta thử là weighted, vì nó dễ hình dung nhất: mỗi đích nhận một phần traffic theo tỉ lệ bạn đặt. Trong thực tế, nó hay dùng để thả một phiên bản mới cho một nhóm nhỏ người dùng trước (canary release), hay để chuyển dần traffic từ hệ thống cũ sang hệ thống mới. Ở đây ta tạo tên `w.example.com` với hai bản ghi: ALB nhận 80%, máy ở us-east-1 nhận 20%.

##### 4.1. Bản ghi thứ nhất trên console

Tạo bản ghi tên `w`, bật Alias trỏ tới ALB giống như Bài 20, nhưng lần này chọn **Routing policy: Weighted**. Form hiện thêm vài ô mới:

![Bản ghi weighted: Alias tới ALB, Weight 80, Record ID sg-alb, Evaluate target health Yes]({{ site.baseurl }}/assets/images/post_244/console-05-weighted-record.jpg)

| Ô | Nghĩa là gì | Lab | Khi nào nên đổi |
|---|---|---|---|
| **Weight** | Số từ 0 tới 255. Tỉ lệ traffic của một bản ghi bằng trọng số của nó chia cho tổng trọng số của cả nhóm | 80 | Khi thử bản mới, bắt đầu với 99/1 rồi tăng dần |
| **Health check ID** | Health check gắn với bản ghi này; nếu health check báo hỏng, Route 53 bỏ qua bản ghi | Để trống, vì đã có Evaluate target health | Khi đích là một IP, gần như luôn nên gắn |
| **Evaluate target health** | Với bản ghi Alias: coi bản ghi là hỏng khi ALB không còn target nào healthy | Yes | |
| **Record ID** | Set identifier của bản ghi, không được trùng trong nhóm | `sg-alb` | |

Một trường hợp đặc biệt cần biết: bản ghi có trọng số 0 sẽ không nhận traffic, **trừ khi** mọi bản ghi trong nhóm đều có trọng số 0. Khi đó Route 53 chia đều cho tất cả.

##### 4.2. Các bản ghi còn lại bằng CLI

Thay vì tạo từng bản ghi trên console, ta gộp tất cả bản ghi còn lại của bài vào một change batch: bản ghi weighted thứ hai cho `w`, cùng với các bản ghi cho latency (mục 5), failover (mục 6) và geolocation (mục 7). Khi đọc file, bạn sẽ thấy hai quy tắc. Mỗi bản ghi đều có `SetIdentifier` và đúng một trường riêng của policy mà nó dùng (`Weight`, `Region`, `Failover` hay `GeoLocation`). Bản ghi nào trỏ vào máy us-east-1 thì trỏ bằng IP, nên đều được gắn `HealthCheckId` để Route 53 biết máy còn sống không.

<details markdown="1">
<summary><code>routing.json</code> (8 bản ghi)</summary>

```json
{
  "Comment": "Bai 21: weighted, latency, failover, geolocation",
  "Changes": [
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "w.example.com", "Type": "A", "SetIdentifier": "us-ec2",
        "Weight": 20,
        "TTL": 60, "ResourceRecords": [{ "Value": "23.22.x.x" }],
        "HealthCheckId": "25a268cf-4abd-5102-07ce-9aa04b91f1e4"
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "lat.example.com", "Type": "A", "SetIdentifier": "sg-alb",
        "Region": "ap-southeast-1",
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
          "EvaluateTargetHealth": true
        }
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "lat.example.com", "Type": "A", "SetIdentifier": "us-ec2",
        "Region": "us-east-1",
        "TTL": 60, "ResourceRecords": [{ "Value": "23.22.x.x" }],
        "HealthCheckId": "25a268cf-4abd-5102-07ce-9aa04b91f1e4"
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "fo.example.com", "Type": "A", "SetIdentifier": "primary-sg",
        "Failover": "PRIMARY",
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
          "EvaluateTargetHealth": true
        }
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "fo.example.com", "Type": "A", "SetIdentifier": "secondary-us",
        "Failover": "SECONDARY",
        "TTL": 60, "ResourceRecords": [{ "Value": "23.22.x.x" }],
        "HealthCheckId": "25a268cf-4abd-5102-07ce-9aa04b91f1e4"
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "geo.example.com", "Type": "A", "SetIdentifier": "vn-asia",
        "GeoLocation": { "CountryCode": "VN" },
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
          "EvaluateTargetHealth": true
        }
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "geo.example.com", "Type": "A", "SetIdentifier": "north-america",
        "GeoLocation": { "ContinentCode": "NA" },
        "TTL": 60, "ResourceRecords": [{ "Value": "23.22.x.x" }],
        "HealthCheckId": "25a268cf-4abd-5102-07ce-9aa04b91f1e4"
      }
    },
    {
      "Action": "UPSERT",
      "ResourceRecordSet": {
        "Name": "geo.example.com", "Type": "A", "SetIdentifier": "default",
        "GeoLocation": { "CountryCode": "*" },
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
          "EvaluateTargetHealth": true
        }
      }
    }
  ]
}
```
</details>

Gửi change batch và chờ cho tới khi mọi name server của Route 53 đã cập nhật:

```bash
CID=$(aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://routing.json \
  --query ChangeInfo.Id --output text)
aws route53 wait resource-record-sets-changed --id $CID && echo INSYNC
```

```
INSYNC
```

##### 4.3. Đếm 200 câu trả lời

Giờ kiểm tra tỉ lệ có đúng 80/20 không. Route 53 chọn lại từ đầu cho mỗi câu hỏi, nên chỉ hỏi một lần thì chưa nói lên điều gì; phải hỏi nhiều lần rồi đếm. Đoạn script dưới (chạy bằng `bash`) hỏi thẳng name server 200 lần, đổi IP nhận được thành tên đích cho dễ đọc, rồi đếm:

```bash
NS=ns-1403.awsdns-47.org
for i in $(seq 1 200); do dig -4 @$NS w.example.com A +short | head -1; done \
  | awk -v us=$US '{print ($1==us) ? "us-east-1 (EC2)" : "ap-southeast-1 (ALB)"}' | sort | uniq -c
```

```
 163 ap-southeast-1 (ALB)
  37 us-east-1 (EC2)
```

Kết quả là 81,5% / 18,5%, rất sát với 80/20. Tuy nhiên, con số này có được là nhờ ta hỏi thẳng name server. Người dùng thật thì hỏi qua resolver, và resolver nhớ câu trả lời trong suốt TTL (60 giây). Một resolver lớn phục vụ hàng nghìn người sẽ đưa cả nghìn người đó về **cùng một đích** trong 60 giây ấy. Vì vậy, tỉ lệ thực tế chỉ xấp xỉ 80/20 khi người dùng đến từ rất nhiều resolver khác nhau; với ít người dùng, tỉ lệ có thể lệch đáng kể.

#### 5. Latency: vào region nhanh nhất

Weighted chia traffic mà không quan tâm người dùng ở đâu. Latency thì ngược lại: nó cố đưa mỗi người dùng tới region có độ trễ thấp nhất với họ. Đây là lựa chọn tự nhiên khi bạn chạy cùng một ứng dụng ở nhiều region chỉ để phục vụ người dùng nhanh hơn.

##### 5.1. Giả lập người dùng ở 6 nước

Khó khăn khi thử latency (và geolocation ở mục 7) là: ngồi ở Việt Nam thì chỉ thấy được câu trả lời dành cho người dùng Việt Nam. Để thử người dùng ở nước khác mà không cần máy ở nước đó, ta dùng **EDNS Client Subnet** đã giới thiệu ở phần thuật ngữ. Lệnh `dig +subnet=<dải IP>` gửi kèm câu hỏi một dải IP, và Route 53 sẽ trả lời như thể người hỏi đến từ dải IP đó. Đây không phải mẹo riêng cho lab: các resolver công cộng như Google `8.8.8.8` cũng gửi ECS theo đúng cách này để người dùng nhận câu trả lời hợp với vị trí của họ.

Bảng dưới là các dải IP tôi dùng để đại diện cho người dùng ở 6 nước:

| Người dùng giả lập | Dải IP dùng thử |
|---|---|
| Việt Nam | `14.160.0.0/24` |
| Singapore | `116.12.0.0/24` |
| Nhật | `126.0.0.0/24` |
| Mỹ | `3.80.0.0/24` |
| Đức | `85.214.0.0/24` |
| Brazil | `200.147.0.0/24` |

Hỏi `lat.example.com` thay mặt từng nước:

```bash
for s in 14.160.0.0/24 116.12.0.0/24 126.0.0.0/24 3.80.0.0/24 85.214.0.0/24 200.147.0.0/24; do
  echo "$s -> $(dig -4 @$NS lat.example.com A +short +subnet=$s | head -1)"
done
```

Kết quả (tôi đã đổi IP thành tên đích cho dễ đọc):

```
Việt Nam   14.160.0.0/24    -> ap-southeast-1 (ALB)
Singapore  116.12.0.0/24    -> ap-southeast-1 (ALB)
Nhật       126.0.0.0/24     -> ap-southeast-1 (ALB)
Mỹ         3.80.0.0/24      -> us-east-1 (EC2)
Đức        85.214.0.0/24    -> us-east-1 (EC2)
Brazil     200.147.0.0/24   -> us-east-1 (EC2)
```

Mỗi người dùng được đưa về region **có độ trễ thấp hơn** trong hai region ta có. Người dùng châu Á vào Singapore, người dùng châu Mỹ vào Bắc Virginia. Trường hợp thú vị là Đức: không region nào của ta ở gần châu Âu, nhưng Bắc Virginia vẫn gần châu Âu hơn Singapore (về đường cáp mạng), nên người dùng Đức được đưa sang Mỹ.

##### 5.2. Latency đo cái gì

Cái tên "latency" dễ khiến người mới hiểu nhầm, nên cần nói rõ Route 53 dựa vào đâu để chọn:

- Route 53 dùng **số đo độ trễ do AWS tự thu thập** giữa các mạng của người dùng trên thế giới và các **region của AWS**. Nó không tính khoảng cách trên bản đồ, và cũng không đo độ trễ tới máy chủ cụ thể của bạn.
- Đó là lý do mỗi bản ghi latency khai báo một **region** (`"Region": "us-east-1"`) chứ không khai báo toạ độ hay thành phố. Nếu đích của bạn không nằm trên AWS, hãy chọn region AWS gần đích nhất.
- Các số đo này thay đổi theo thời gian, theo tình trạng mạng. Cùng một người dùng, hôm nay có thể vào region này, tuần sau lại vào region khác.
- Nếu mọi đích đều có health check (hay Evaluate target health với Alias), thì khi region gần nhất gặp sự cố, người dùng sẽ được đưa sang region gần thứ hai thay vì nhận một đích đã chết.

#### 6. Failover: tự chuyển sang bản dự phòng

Failover là policy dành cho mô hình active-passive: bình thường mọi người dùng vào bản chính, và chỉ khi bản chính hỏng thì Route 53 mới đưa họ sang bản dự phòng. Đây là phần quan trọng nhất của bài, vì failover chỉ có giá trị khi nó thực sự chuyển được lúc có sự cố. Ta sẽ không chỉ cấu hình mà còn cố ý làm hỏng bản chính để đo xem mất bao lâu.

##### 6.1. Cấu hình

Tên `fo.example.com` đã được tạo trong change batch ở mục 4.2, gồm hai bản ghi:

| Bản ghi | Vai trò | Đích | Route 53 biết đích sống hay chết nhờ |
|---|---|---|---|
| `primary-sg` | PRIMARY | ALB ở Singapore (Alias) | Evaluate target health: ALB còn target nào healthy không |
| `secondary-us` | SECONDARY | Máy ở us-east-1 (IP) | Health check `todo-edge-us` |

Quy tắc chọn rất đơn giản: bản chính healthy thì luôn trả bản chính; bản chính hỏng và bản dự phòng healthy thì trả bản dự phòng.

##### 6.2. Làm hỏng bản chính

Để giả lập sự cố ở Singapore mà không phải xoá gì, ta đổi đường dẫn health check của target group thành `/nope`. App không có đường dẫn này nên trả về 404, và ALB sẽ coi cả hai máy là hỏng. Sau đó, cứ 5 giây ta xem trạng thái các target và hỏi `fo` một lần, để biết chính xác lúc nào Route 53 chuyển hướng (chạy bằng `bash`):

```bash
TG=$(terraform -chdir=infra/asg output -raw target_group_arn)
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /nope \
  --query "TargetGroups[0].HealthCheckPath" --output text
while :; do
  h=$(aws elbv2 describe-target-health --target-group-arn $TG \
      --query "TargetHealthDescriptions[].TargetHealth.State" --output text | tr '\t' ,)
  echo "$(date +%T) targets=$h fo=$(dig -4 @$NS fo.example.com A +short | head -1)"
  sleep 5
done
```

Kết quả (chỉ giữ lại các dòng có thay đổi, và đổi IP thành tên đích):

```
13:03:50 +0s   đổi health check path của target group thành /nope
13:03:50 +0s   targets=healthy,healthy      fo=ap-southeast-1 (ALB)
13:04:23 +33s  targets=unhealthy,unhealthy  fo=ap-southeast-1 (ALB)
13:04:42 +49s  targets=unhealthy,unhealthy  fo=us-east-1 (EC2)
```

Quá trình chuyển gồm hai chặng nối tiếp nhau:

- Mất **33 giây** để ALB nhận ra hai máy đã hỏng. Con số này khớp với cấu hình target group ở Bài 16: kiểm tra mỗi 10 giây, hỏng 2 lần liên tiếp thì đánh dấu unhealthy.
- Thêm **16 giây** nữa để Route 53 thấy ALB không còn target healthy và chuyển `fo` sang us-east-1.

Có một câu hỏi thú vị: trong lúc ALB coi mọi máy là hỏng, nếu gọi thẳng vào ALB thì sao?

```bash
curl -s http://$ALB/api/info
```

```
{"version": "v2", "host": "ip-10-0-10-39.ap-southeast-1.compute.internal"}
```

ALB vẫn trả lời bình thường. Đây là hành vi có chủ đích, gọi là **fail open**: khi **mọi** target đều bị đánh dấu hỏng, ALB đoán rằng nhiều khả năng health check bị cấu hình sai, nên nó vẫn gửi request tới tất cả các target thay vì chặn hết. Route 53 thì không suy luận như vậy, nó chỉ thấy "không còn target healthy" và chuyển đi. Trong lab này, app thật ra vẫn chạy tốt, chỉ có health check bị sai, nên việc chuyển sang Mỹ là không cần thiết. Bài học rút ra: health check phải kiểm tra đúng thứ bạn quan tâm, vì một health check sai có thể gây ra failover không đáng có.

##### 6.3. Sửa lại

Trả đường dẫn health check về `/health` và tiếp tục quan sát bằng vòng lặp ở trên:

```bash
aws elbv2 modify-target-group --target-group-arn $TG --health-check-path /health \
  --query "TargetGroups[0].HealthCheckPath" --output text
```

```
13:04:50 +0s   trả health check path về /health
13:04:51 +0s   targets=unhealthy,unhealthy  fo=us-east-1 (EC2)
13:05:24 +33s  targets=healthy,healthy      fo=us-east-1 (EC2)
13:05:34 +44s  targets=healthy,healthy      fo=ap-southeast-1 (ALB)
```

Khi bản chính healthy trở lại, Route 53 **tự chuyển người dùng về** bản chính (gọi là failback) sau 44 giây, mà bạn không phải làm gì.

Một lưu ý về Auto Scaling: ASG ở Bài 18 dùng `health_check_type = "ELB"`, nghĩa là máy bị ALB coi là hỏng đủ lâu thì ASG sẽ xoá nó và tạo máy mới. Trong lab này, máy chỉ "hỏng" khoảng một phút và ASG chưa kịp thay máy nào. Nếu bạn làm lại, đừng để `/nope` quá lâu, nếu không ASG sẽ thay toàn bộ máy dù chúng chẳng hỏng gì.

##### 6.4. Người dùng thật mất bao lâu

Các con số ở trên đo thời điểm **name server** đổi câu trả lời. Nhưng như Bài 20 đã cho thấy, người dùng hỏi qua resolver, và resolver nhớ câu trả lời trong suốt TTL. Người dùng đã hỏi `fo` ngay trước sự cố sẽ còn giữ IP của Singapore thêm tối đa 60 giây (TTL của Alias tới ALB). Vì vậy, thời gian gián đoạn tối đa mà một người dùng có thể gặp xấp xỉ bằng:

> thời gian phát hiện hỏng + thời gian Route 53 cập nhật + TTL

Với lab này là khoảng 50 giây + 60 giây, tức gần 2 phút. Muốn rút ngắn, bạn có thể dùng health check chế độ Fast (10 giây), giảm failure threshold, và hạ TTL. Đổi lại, bạn tốn thêm tiền và dễ gặp failover oan khi mạng chập chờn.

#### 7. Geolocation: theo quốc gia của người dùng

Latency chọn đích theo tốc độ, còn geolocation chọn đích theo **người dùng đang ở đâu**. Thoạt nghe hai thứ có vẻ giống nhau, nhưng mục này sẽ cho thấy chúng cho kết quả rất khác. Tên `geo.example.com` đã được tạo ở mục 4.2 với ba bản ghi: người dùng ở Việt Nam vào ALB, người dùng ở Bắc Mỹ (mã châu lục `NA`) vào máy us-east-1, và mọi người dùng còn lại (bản ghi default, mã quốc gia `*`) vào ALB.

##### 7.1. Khi không có bản ghi default

Để hiểu bản ghi default quan trọng thế nào, hãy thử xoá nó đi. Lệnh `DELETE` phải ghi đúng y bản ghi đang có, nên file `geo-del-default.json` chép lại nguyên bản ghi default từ change batch ở mục 4.2:

```json
{
  "Changes": [
    {
      "Action": "DELETE",
      "ResourceRecordSet": {
        "Name": "geo.example.com",
        "Type": "A",
        "SetIdentifier": "default",
        "GeoLocation": {
          "CountryCode": "*"
        },
        "AliasTarget": {
          "HostedZoneId": "Z1LMS91P8CMLE5",
          "DNSName": "dualstack.todo-asg-tf-alb-1009515688.ap-southeast-1.elb.amazonaws.com",
          "EvaluateTargetHealth": true
        }
      }
    }
  ]
}
```

```bash
CID=$(aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://geo-del-default.json \
  --query ChangeInfo.Id --output text)
aws route53 wait resource-record-sets-changed --id $CID
```

Giờ hỏi thay mặt ba người dùng: một ở Việt Nam (có bản ghi riêng), một ở Nhật (không có bản ghi nào khớp), một ở Mỹ (khớp châu lục Bắc Mỹ):

```bash
dig -4 @$NS geo.example.com A +subnet=14.160.0.0/24 +noall +answer +comments   # Việt Nam
dig -4 @$NS geo.example.com A +subnet=126.0.0.0/24 +noall +answer +comments    # Nhật
dig -4 @$NS geo.example.com A +subnet=3.80.0.0/24 +noall +answer +comments     # Mỹ
```

```
Việt Nam: status: NOERROR   geo.example.com. 60 IN A 52.77.x.x
                            geo.example.com. 60 IN A 47.131.x.x
Nhật:     status: NOERROR   (không có bản ghi nào)
Mỹ:       status: NOERROR   geo.example.com. 60 IN A 23.22.x.x
```

Người dùng ở Việt Nam và Mỹ vẫn nhận đúng đích. Nhưng người dùng ở Nhật không khớp với quốc gia hay châu lục nào đã khai báo, nên Route 53 trả về **câu trả lời rỗng**: trạng thái `NOERROR` nhưng không có IP nào. Với người dùng ở Nhật, API coi như không tồn tại. Đây là lỗi rất dễ mắc khi dùng geolocation, nên hãy nhớ: geolocation **luôn cần một bản ghi default**, trừ khi bạn cố ý chặn mọi vùng không được khai báo.

##### 7.2. Default trỏ về us-east-1

Tạo lại bản ghi default, lần này cho nó trỏ về máy us-east-1 thay vì ALB. File `geo-default-us.json`:

```json
{
  "Changes": [
    {
      "Action": "CREATE",
      "ResourceRecordSet": {
        "Name": "geo.example.com",
        "Type": "A",
        "SetIdentifier": "default",
        "GeoLocation": {
          "CountryCode": "*"
        },
        "TTL": 60,
        "ResourceRecords": [
          {
            "Value": "23.22.x.x"
          }
        ],
        "HealthCheckId": "25a268cf-4abd-5102-07ce-9aa04b91f1e4"
      }
    }
  ]
}
```

Gửi file này bằng `change-resource-record-sets` như trên, rồi hỏi lại thay mặt cả 6 nước như ở mục 5:

```
Việt Nam   14.160.0.0/24    -> ap-southeast-1 (ALB)
Singapore  116.12.0.0/24    -> us-east-1 (EC2)
Nhật       126.0.0.0/24     -> us-east-1 (EC2)
Mỹ         3.80.0.0/24      -> us-east-1 (EC2)
Đức        85.214.0.0/24    -> us-east-1 (EC2)
Brazil     200.147.0.0/24   -> us-east-1 (EC2)
```

Hãy so sánh với kết quả latency ở mục 5.1. Người dùng ở **Singapore** giờ bị đưa sang tận Mỹ, dù ALB nằm ngay tại Singapore. Lý do là geolocation chỉ quan tâm **người dùng ở đâu** và bản ghi nào khớp với vị trí đó; Singapore không có bản ghi riêng nên rơi vào default. Nó hoàn toàn không xét đích nào nhanh hơn. Vì vậy, hãy dùng geolocation khi lý do là luật lệ hay nội dung (dữ liệu của người dùng Việt Nam phải được xử lý ở châu Á, trang tiếng Nhật cho người dùng Nhật, chặn một số quốc gia), còn khi mục tiêu là tốc độ thì dùng latency.

Khi một người dùng khớp với nhiều bản ghi cùng lúc, bản ghi **cụ thể nhất** được chọn. Thứ tự ưu tiên là: tiểu bang (chỉ có ở Mỹ), rồi quốc gia, rồi châu lục, cuối cùng mới tới default.

##### 7.3. Một chuyện cần biết về resolver

Trong lab, ta tự gửi ECS nên Route 53 biết chính xác "người dùng" ở đâu. Với người dùng thật, Route 53 đoán vị trí theo ECS nếu resolver có gửi kèm, còn không thì đoán theo **IP của chính resolver**. Google `8.8.8.8` có gửi ECS, nhưng Cloudflare `1.1.1.1` thì không (vì lý do riêng tư). Hệ quả là một người dùng ở Việt Nam nhưng dùng một resolver đặt ở Singapore không gửi ECS sẽ bị Route 53 coi như người dùng Singapore. Đây là giới hạn chung của mọi cách định tuyến dựa vào DNS, không riêng gì Route 53.

#### 8. Khi đích phụ hỏng

Ở mục 6, ta làm hỏng bản chính. Giờ thử chiều ngược lại: chuyện gì xảy ra khi máy ở us-east-1 (đích được dùng trong cả bốn policy) gặp sự cố? Vì các bản ghi trỏ tới máy này đều gắn health check, ta kỳ vọng Route 53 sẽ tự loại nó khỏi mọi câu trả lời. Để giả lập sự cố, ta xoá rule mở cổng 8000 trong Security Group của máy, khiến mọi checker không kết nối được nữa. Lệnh dưới đây lấy ID của Security Group và của rule từ state Terraform, rồi xoá rule:

```bash
SG=$(terraform -chdir=infra/edge-us state show aws_security_group.api | awk -F'"' '/^ *id /{print $2}')
SGR=$(terraform -chdir=infra/edge-us state show aws_vpc_security_group_ingress_rule.api | awk -F'"' '/security_group_rule_id/{print $2}')
aws ec2 revoke-security-group-ingress --region us-east-1 --group-id $SG --security-group-rule-ids $SGR
```

Sau đó, cứ vài giây tôi đếm hai thứ: có bao nhiêu checker còn báo OK, và trong 40 câu hỏi `w` có bao nhiêu lần trả về us-east-1:

```
13:05:47 +0s    xoá rule mở cổng 8000 của máy us-east-1
13:05:52 +1s    checker báo OK=16/16  w->us=8/40
13:07:13 +83s   checker báo OK=16/16  w->us=10/40
13:07:24 +91s   checker báo OK=6/16   w->us=4/40
13:07:34 +102s  checker báo OK=0/16   w->us=7/40
13:07:43 +112s  checker báo OK=0/16   w->us=0/40
```

Kết quả cho thấy hai giai đoạn:

- Trong gần một phút rưỡi đầu, cả 16 checker vẫn báo OK. Đó là vì mỗi checker cần 3 lần hỏng liên tiếp, mỗi lần cách nhau 30 giây, tức khoảng **90 giây** mới báo hỏng. Bản chính ALB ở mục 6 được phát hiện nhanh hơn, vì target group kiểm tra mỗi 10 giây.
- Khoảng 10–20 giây sau khi checker báo hỏng, `w` ngừng trả về us-east-1 hẳn, và toàn bộ traffic được dồn về ALB.

Trang Health checks trên console cũng phản ánh đúng tình trạng này:

![Health checks: todo-edge-us Unhealthy, todo-alb-sg Healthy]({{ site.baseurl }}/assets/images/post_244/console-06-hc-list-unhealthy.jpg)

Để khôi phục, ta có thể thêm lại rule bằng tay, nhưng có cách hay hơn. Rule bị xoá ngoài Terraform, nên Terraform sẽ phát hiện hạ tầng thực tế đã lệch khỏi code (gọi là drift). Chạy `plan` để thấy điều đó:

```bash
terraform -chdir=infra/edge-us plan
```

```
  # aws_vpc_security_group_ingress_rule.api will be created
  + resource "aws_vpc_security_group_ingress_rule" "api" {
      + cidr_ipv4              = "0.0.0.0/0"
      + from_port              = 8000
      + ip_protocol            = "tcp"
      + to_port                = 8000
      ...
    }

Plan: 1 to add, 0 to change, 0 to destroy.
```

Terraform đề xuất tạo lại đúng rule đã mất. Chạy `terraform apply`, rule được tạo lại và health check healthy trở lại sau **107 giây**.

#### 9. Làm bằng Terraform

Các bản ghi ở trên được tạo bằng console và CLI để bạn thấy rõ từng bước. Phần này viết lại health check, bản ghi failover và bản ghi weighted bằng Terraform, đặt trong một file mới `routing.tf` của stack `infra/dns` (Bài 20). Có một vấn đề nhỏ cần giải quyết: bản ghi cần IP của máy us-east-1, mà máy này thuộc một stack khác (`infra/edge-us`). Thay vì chép IP bằng tay, ta dùng data source `terraform_remote_state` để đọc output `public_ip` trực tiếp từ state của stack kia.

<details markdown="1">
<summary><code>infra/dns/routing.tf</code></summary>

```hcl
# Bài 21: health check + hai routing policy, đích thứ hai là máy của stack infra/edge-us.
data "terraform_remote_state" "edge_us" {
  backend = "local"
  config = {
    path = "${path.module}/../edge-us/terraform.tfstate"
  }
}

locals {
  us_ip = data.terraform_remote_state.edge_us.outputs.public_ip
}

resource "aws_route53_health_check" "us" {
  ip_address        = local.us_ip
  port              = 8000
  type              = "HTTP"
  resource_path     = "/health"
  request_interval  = 30
  failure_threshold = 3

  tags = { Name = "tf-edge-us" }
}

# ---------- Failover: tf-fo ----------
resource "aws_route53_record" "fo_primary" {
  zone_id        = data.aws_route53_zone.main.zone_id
  name           = "tf-fo.${var.domain}"
  type           = "A"
  set_identifier = "primary-sg"

  failover_routing_policy {
    type = "PRIMARY"
  }

  alias {
    name                   = data.aws_lb.api.dns_name
    zone_id                = data.aws_lb.api.zone_id
    evaluate_target_health = true # ALB không còn target khoẻ thì coi là hỏng
  }
}

resource "aws_route53_record" "fo_secondary" {
  zone_id         = data.aws_route53_zone.main.zone_id
  name            = "tf-fo.${var.domain}"
  type            = "A"
  set_identifier  = "secondary-us"
  ttl             = 60
  records         = [local.us_ip]
  health_check_id = aws_route53_health_check.us.id

  failover_routing_policy {
    type = "SECONDARY"
  }
}

# ---------- Weighted: tf-w, 80/20 ----------
resource "aws_route53_record" "w_sg" {
  zone_id        = data.aws_route53_zone.main.zone_id
  name           = "tf-w.${var.domain}"
  type           = "A"
  set_identifier = "sg-alb"

  weighted_routing_policy {
    weight = 80
  }

  alias {
    name                   = data.aws_lb.api.dns_name
    zone_id                = data.aws_lb.api.zone_id
    evaluate_target_health = true
  }
}

resource "aws_route53_record" "w_us" {
  zone_id         = data.aws_route53_zone.main.zone_id
  name            = "tf-w.${var.domain}"
  type            = "A"
  set_identifier  = "us-ec2"
  ttl             = 60
  records         = [local.us_ip]
  health_check_id = aws_route53_health_check.us.id

  weighted_routing_policy {
    weight = 20
  }
}
```
</details>

Thêm một output vào `outputs.tf` để tiện tra ID của health check:

```hcl
output "health_check_us_id" { value = aws_route53_health_check.us.id }
```

Nếu bạn đã quen change batch ở mục 4.2, bảng dưới cho thấy mỗi khối Terraform tương ứng với trường nào:

| Khối Terraform | Tương ứng trong CLI | Ghi chú |
|---|---|---|
| `set_identifier` | `SetIdentifier` | Bắt buộc với mọi policy trừ Simple |
| `failover_routing_policy { type }` | `Failover` | Giá trị `PRIMARY` hay `SECONDARY` |
| `weighted_routing_policy { weight }` | `Weight` | |
| `latency_routing_policy { region }`, `geolocation_routing_policy { country / continent }` | `Region`, `GeoLocation` | Code này không dùng, nhưng cách viết tương tự |
| `health_check_id` | `HealthCheckId` | Nên có với mọi bản ghi trỏ tới IP |

Apply:

```bash
terraform -chdir=infra/dns apply
```

```
aws_route53_health_check.us: Creation complete after 2s [id=01a268e0-2588-5102-09d6-3decabf77c37]
aws_route53_record.w_sg: Creation complete after 47s [id=Z02464652Y9U835DDUAP6_tf-w.example.com_A_sg-alb]
aws_route53_record.fo_primary: Creation complete after 47s [id=Z02464652Y9U835DDUAP6_tf-fo.example.com_A_primary-sg]
aws_route53_record.fo_secondary: Creation complete after 47s [id=Z02464652Y9U835DDUAP6_tf-fo.example.com_A_secondary-us]
aws_route53_record.w_us: Creation complete after 47s [id=Z02464652Y9U835DDUAP6_tf-w.example.com_A_us-ec2]
...
Apply complete! Resources: 7 added, 0 changed, 0 destroyed.
```

Kết quả có 7 tài nguyên: 5 của bài này, cộng với `tf-api` và `tf-www` của Bài 20 nằm cùng stack. Để ý ID của các bản ghi có `set_identifier`: chúng có thêm phần đuôi như `_sg-alb`, `_primary-sg`. Đó là cách Terraform phân biệt các bản ghi cùng tên, cùng loại trong state.

Thử lại bằng các lệnh ở mục 4.3 và mục 6, với tên `tf-w` và `tf-fo`:

```
  77 ap-southeast-1 (ALB)      # 100 câu hỏi tf-w.example.com
  23 us-east-1 (EC2)
47.131.x.x                     # tf-fo.example.com: bản chính (ALB)
52.77.x.x
```

Tỉ lệ weighted vẫn sát 80/20, và `tf-fo` đang trả về bản chính đúng như mong đợi.

#### 10. Kiểm tra: routing có đúng không

Phần kiểm tra đi qua ba mức: đọc lại cấu hình, hỏi AWS về trạng thái health check, và cuối cùng là các phép thử thật mà ta đã làm suốt bài.

##### 10.1. Đọc lại cấu hình

Liệt kê mọi bản ghi có set identifier (tức mọi bản ghi dùng routing policy), cùng các trường quan trọng của chúng:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE \
  --query "ResourceRecordSets[?SetIdentifier].[Name,SetIdentifier,Weight,Region,Failover,GeoLocation.CountryCode||GeoLocation.ContinentCode,HealthCheckId]" \
  --output table
```

```
---------------------------------------------------------------------------------------------------------------------------------
|                                                    ListResourceRecordSets                                                     |
+---------------------+----------------+-------+-----------------+------------+-------+-----------------------------------------+
|  fo.example.com.    |  primary-sg    |  None |  None           |  PRIMARY   |  None |  None                                   |
|  fo.example.com.    |  secondary-us  |  None |  None           |  SECONDARY |  None |  25a268cf-4abd-5102-07ce-9aa04b91f1e4   |
|  geo.example.com.   |  default       |  None |  None           |  None      |  *    |  25a268cf-4abd-5102-07ce-9aa04b91f1e4   |
|  geo.example.com.   |  north-america |  None |  None           |  None      |  NA   |  25a268cf-4abd-5102-07ce-9aa04b91f1e4   |
|  geo.example.com.   |  vn-asia       |  None |  None           |  None      |  VN   |  None                                   |
|  lat.example.com.   |  sg-alb        |  None |  ap-southeast-1 |  None      |  None |  None                                   |
|  lat.example.com.   |  us-ec2        |  None |  us-east-1      |  None      |  None |  25a268cf-4abd-5102-07ce-9aa04b91f1e4   |
|  tf-fo.example.com. |  primary-sg    |  None |  None           |  PRIMARY   |  None |  None                                   |
|  tf-fo.example.com. |  secondary-us  |  None |  None           |  SECONDARY |  None |  01a268e0-2588-5102-09d6-3decabf77c37   |
|  tf-w.example.com.  |  sg-alb        |  80   |  None           |  None      |  None |  None                                   |
|  tf-w.example.com.  |  us-ec2        |  20   |  None           |  None      |  None |  01a268e0-2588-5102-09d6-3decabf77c37   |
|  w.example.com.     |  sg-alb        |  80   |  None           |  None      |  None |  None                                   |
|  w.example.com.     |  us-ec2        |  20   |  None           |  None      |  None |  25a268cf-4abd-5102-07ce-9aa04b91f1e4   |
+---------------------+----------------+-------+-----------------+------------+-------+-----------------------------------------+
```

Khi đọc bảng này, hãy kiểm tra bốn điều. Mỗi nhóm cùng tên chỉ dùng một loại policy. Mọi bản ghi trỏ tới IP (các bản ghi `us-ec2`, `secondary-us`, `north-america`, `default`) đều có `HealthCheckId`. Nhóm geolocation có bản ghi `*` làm default. Nhóm failover có đủ cả PRIMARY lẫn SECONDARY. Các bản ghi Alias trỏ tới ALB không cần `HealthCheckId` vì đã dùng Evaluate target health.

##### 10.2. Hỏi AWS

Đếm xem mỗi health check có bao nhiêu checker đang báo thành công:

```bash
for id in $HC_US $HC_ALB; do
  aws route53 get-health-check-status --health-check-id $id \
    --query "length(HealthCheckObservations[?starts_with(StatusReport.Status,'Success')])"
done
```

Mỗi health check có khoảng 16 checker. Nếu đa số báo `Success` thì đích healthy. Việc một hai checker thỉnh thoảng báo lỗi mạng là bình thường và không ảnh hưởng gì, nhờ ngưỡng 18% đã nói ở mục 1.2.

##### 10.3. Thử thật

Các phép thử thật đã được làm xuyên suốt mục 4 tới mục 8: đếm 200 câu trả lời weighted, giả lập người dùng ở 6 nước cho latency và geolocation, làm hỏng bản chính để đo failover và failback, và làm hỏng đích phụ. Đây là kiểu kiểm tra đáng tin nhất, và cũng là lời khuyên quan trọng nhất của bài: **đừng tin vào một cơ chế failover mà bạn chưa từng thấy nó chuyển**. Nhiều đội chỉ phát hiện failover không hoạt động vào đúng ngày có sự cố thật.

#### Dọn tài nguyên

Bài này tạo khá nhiều thứ ở hai region, nên cần dọn theo đúng thứ tự: bản ghi trước, health check sau (vì không xoá được health check khi còn bản ghi dùng nó), rồi tới các stack Terraform.

**Bản ghi tạo bằng console và CLI** được xoá bằng change batch `DELETE`. Như Bài 20, `DELETE` đòi ghi đúng y nội dung bản ghi, nên cách an toàn là đọc bản ghi ra rồi đổi `Action`. Câu truy vấn dưới lấy mọi bản ghi có set identifier, trừ những bản ghi `tf-*` của Terraform:

```bash
aws route53 list-resource-record-sets --hosted-zone-id $ZONE \
  --query "ResourceRecordSets[?SetIdentifier && !starts_with(Name,'tf-')]" > lab21-records.json
python3 -c '
import json; r = json.load(open("lab21-records.json"))
print(json.dumps({"Changes": [{"Action": "DELETE", "ResourceRecordSet": x} for x in r]}))' > delete21.json
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch file://delete21.json --query ChangeInfo.Status
```

**Health check** tạo bằng console và CLI xoá sau khi các bản ghi dùng chúng đã đi. Nếu xoá trước, Route 53 báo lỗi `HealthCheckInUse`:

```bash
aws route53 delete-health-check --health-check-id $HC_US && echo OK
aws route53 delete-health-check --health-check-id $HC_ALB && echo OK
```

**Hai stack Terraform** xoá bằng `destroy`. Terraform tự lo thứ tự xoá bên trong mỗi stack:

```bash
terraform -chdir=infra/dns destroy       # 7 tài nguyên: bản ghi tf-* và health check tf-edge-us
terraform -chdir=infra/edge-us destroy   # máy, SG, default subnet us-east-1
```

Còn stack `infra/asg` (ALB) thì Bài 22 sẽ dùng tiếp để gắn HTTPS. Nếu bạn học tiếp ngay thì cứ giữ; nếu nghỉ lâu thì `terraform destroy` rồi apply lại khi cần.

Cuối cùng, kiểm tra không còn gì sót lại: số health check, các bản ghi trong zone, và số máy ở us-east-1:

```bash
aws route53 list-health-checks --query "length(HealthChecks)"
aws route53 list-resource-record-sets --hosted-zone-id $ZONE --query "ResourceRecordSets[].[Name,Type]" --output text
aws ec2 describe-instances --region us-east-1 --filters Name=instance-state-name,Values=pending,running,stopped \
  --query "length(Reservations[].Instances[])"
```

```
0
example.com.	NS
example.com.	SOA
0
```

Tổng cộng, lab đã xoá 9 bản ghi (8 bản ghi tạo bằng CLI và bản ghi `w` tạo trên console), 2 health check, stack `infra/dns` (7 tài nguyên) và stack `infra/edge-us` (5 tài nguyên: máy, Security Group, 2 rule và default subnet). Zone chỉ còn lại NS và SOA.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| 3 health check | Đã xoá | Có, khoảng 0,50 USD/tháng mỗi cái |
| Bản ghi weighted, latency, failover, geolocation | Đã xoá | Rất ít (tính theo số câu hỏi) |
| Stack `infra/edge-us` | Đã xoá | Có, tiền máy và IPv4 |
| Stack `infra/asg` | Giữ cho Bài 22 | Có, khoảng 0,057 USD/giờ |
| Hosted zone | Giữ | 0,50 USD/tháng |

#### Tóm tắt

- **Routing policy** quyết định câu trả lời khi một tên có nhiều bản ghi cùng loại; mỗi bản ghi trong nhóm có một **set identifier** riêng. Bài này làm thật bốn policy: weighted, latency, failover và geolocation.
- **Health check** dùng 16 checker ở 8 region, kiểm tra mỗi 30 giây. Một checker thấy lỗi 3 lần liên tiếp thì báo unhealthy, và đích được coi là healthy khi hơn 18% checker báo healthy. Đích phải cho checker từ internet truy cập; nếu đích nằm trong subnet private thì kiểm tra ALB đứng trước nó, hay dùng health check theo CloudWatch alarm hoặc calculated.
- Bản ghi **Alias tới ALB** dùng **Evaluate target health** thay cho health check riêng; bản ghi **trỏ tới IP** thì nên gắn health check.
- **Weighted** 80/20 cho kết quả 163/37 trên 200 câu hỏi. Với người dùng thật, tỉ lệ lệch hơn vì resolver nhớ câu trả lời trong TTL.
- **Latency** chọn theo độ trễ tới **region AWS**. **Geolocation** chọn theo **vị trí người dùng** và luôn cần **bản ghi default**; thiếu nó, người dùng ở vùng không khai báo nhận câu trả lời rỗng. Geolocation có thể đưa người dùng tới đích xa hơn, nên chỉ dùng khi lý do là luật lệ hay nội dung.
- **Failover** đo thật: bản chính hỏng thì sau 49 giây Route 53 chuyển sang bản dự phòng; bản chính healthy trở lại thì sau 44 giây tự chuyển về. Người dùng thật còn phải chờ thêm TTL. ALB **fail open** khi mọi target hỏng, nhưng Route 53 vẫn coi nó là hỏng.
- Khi một đích trỏ bằng IP gặp sự cố, health check chuẩn mất khoảng 90 giây mới phát hiện.
- Với Terraform: dùng `aws_route53_health_check`, các khối `*_routing_policy` cùng `set_identifier`, và đọc output của stack khác bằng `terraform_remote_state`.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Active-passive, chuyển sang site dự phòng hay trang tĩnh khi site chính hỏng" | **Failover** + health check (với Alias: Evaluate target health) |
| "Người dùng vào region có độ trễ thấp nhất" | **Latency** |
| "Người dùng ở châu Âu phải được phục vụ bởi server ở châu Âu (luật dữ liệu)", "chặn nội dung theo quốc gia" | **Geolocation** (nhớ bản ghi default) |
| "Chuyển dần 10% traffic sang phiên bản mới", "blue/green ở mức DNS" | **Weighted** |
| "Dời bớt traffic từ region này sang region lân cận" | **Geoproximity** với bias |
| "Trả về nhiều IP, bỏ IP hỏng, không cần load balancer" | **Multivalue answer** + health check (không thay thế được ELB) |
| "Định tuyến theo dải IP của nhà mạng hay của khách hàng biết trước" | **IP-based** routing |
| "Health check cho tài nguyên trong subnet private" | Health check theo **CloudWatch alarm** |
| "Gộp nhiều health check: healthy khi ít nhất 2/3 thành phần healthy" | **Calculated health check** |
| "Nhận thông báo khi health check hỏng" | CloudWatch alarm trên metric `HealthCheckStatus` + SNS |

#### Câu hỏi ôn tập

**Câu 1.** Một công ty chạy ứng dụng ở `us-east-1` sau ALB. Họ muốn khi cả region gặp sự cố, người dùng được tự động chuyển tới một trang bảo trì tĩnh ở region khác. Cấu hình Route 53 nào phù hợp?

- A. Weighted 50/50 giữa ALB và trang bảo trì.
- B. Failover: PRIMARY là Alias tới ALB (Evaluate target health), SECONDARY trỏ tới trang bảo trì.
- C. Latency giữa hai region.
- D. Simple với hai giá trị.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Yêu cầu này là mô hình active-passive, đúng việc của failover. A sai vì một nửa người dùng sẽ vào trang bảo trì ngay cả khi ALB healthy. C sai vì latency chọn theo độ trễ, nên người dùng gần region thứ hai sẽ vào trang bảo trì. D không có health check nên không biết khi nào cần chuyển.
</details>

**Câu 2.** Công ty có ứng dụng ở `eu-central-1` và `ap-southeast-1`. Luật yêu cầu khách ở Đức phải được phục vụ ở `eu-central-1`, bất kể độ trễ mạng. Chọn routing policy nào?

- A. Latency.
- B. Geolocation, bản ghi Đức trỏ `eu-central-1`, kèm bản ghi default.
- C. Weighted.
- D. Multivalue answer.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Geolocation chọn theo vị trí của người dùng, đúng với yêu cầu pháp lý. A sai vì latency có thể đưa khách Đức sang region khác nếu số đo độ trễ thay đổi. C và D chọn ngẫu nhiên.
</details>

**Câu 3.** Một tên dùng geolocation có ba bản ghi: Việt Nam, Hoa Kỳ và châu Âu. Khách ở Nhật báo không phân giải được tên miền. Nguyên nhân là gì?

- A. Thiếu health check.
- B. Thiếu bản ghi default (`*`); khách không khớp vùng nào thì Route 53 trả câu trả lời rỗng.
- C. TTL quá cao.
- D. Phải dùng latency.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Lab mục 7.1 đã thấy đúng hiện tượng này: trạng thái `NOERROR` nhưng không có bản ghi nào. Cách sửa là thêm bản ghi default.
</details>

**Câu 4.** Một ứng dụng chạy trên EC2 trong subnet private, không có IP public. Đội muốn bản ghi failover của Route 53 biết khi ứng dụng hỏng. Cách nào khả thi?

- A. Health check HTTP tới IP private của EC2.
- B. Tạo CloudWatch alarm trên một metric phản ánh sức khoẻ ứng dụng, rồi tạo health check theo trạng thái alarm đó.
- C. Mở Security Group cho `0.0.0.0/0`.
- D. Bật Evaluate target health trên bản ghi A trỏ IP private.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Checker của Route 53 nằm ngoài internet nên không gọi được IP private (A sai). C không giúp gì vì máy vốn không có IP public. D sai vì Evaluate target health chỉ có ở bản ghi Alias.
</details>

**Câu 5.** Đội muốn đưa 5% người dùng sang phiên bản mới chạy sau một ALB thứ hai, rồi tăng dần nếu ổn. Nên chọn gì, và cần lưu ý gì?

- A. Weighted 95/5; lưu ý resolver nhớ câu trả lời trong TTL nên tỉ lệ thực tế chỉ xấp xỉ.
- B. Failover với bản mới là SECONDARY.
- C. Geolocation cho 5% quốc gia.
- D. Multivalue answer với hai ALB.

<details markdown="1">
<summary>Đáp án</summary>

**A.** Weighted chia traffic theo tỉ lệ; trong lab, 80/20 cho ra 81,5/18,5 khi hỏi thẳng name server, và với người dùng thật qua resolver thì còn lệch hơn. B sai vì bản mới chỉ nhận traffic khi bản cũ hỏng. C chia theo vùng chứ không theo tỉ lệ. D không đặt được tỉ lệ, và Multivalue cũng không trỏ Alias tới ALB được.
</details>

Đến đây, `api.example.com` đã có tên miền đẹp và có thể chạy ở nhiều region. Nhưng mọi thứ vẫn đang chạy trên HTTP, không mã hoá. Bài sau giới thiệu ACM: ta xin một **chứng chỉ TLS miễn phí** cho `api.example.com`, xác minh quyền sở hữu tên miền bằng một bản ghi DNS trong hosted zone, gắn chứng chỉ vào ALB để có **HTTPS**, và chuyển mọi request HTTP sang HTTPS.
