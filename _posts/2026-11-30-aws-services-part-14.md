---
layout: post
title:  "237. AWS cho backend developer (Bài 14: EC2 phần 3: ổ đĩa EBS, snapshot, AMI riêng, instance store và EFS)."
date:   2026-11-30 10:10:00 +0700
author: thach
categories: [Coding, DevOps]
tags: [AWS, EC2, EBS, Snapshot, AMI, Instance Store, EFS, Terraform]
image: assets/images/post_356/aws.jpg
series: aws-services
series_order: 14
---
Cuối Bài 13 có hai vấn đề chưa giải:

1. File `todos.json` nằm trên **ổ gốc** của máy. Khi Terraform thay máy (deploy kiểu immutable), dữ liệu bị xoá cùng máy cũ.
2. Hai máy chạy todo API thì mỗi máy có một `todos.json` riêng. Thêm todo ở máy này, máy kia không thấy.

Trên VPS, bạn sẽ gắn thêm một ổ cứng cho dữ liệu, chép backup bằng `rsync`, và dựng NFS nếu nhiều máy cần chung thư mục. AWS có sẵn từng mảnh đó dưới dạng dịch vụ: **EBS** (ổ cứng mạng), **snapshot** (bản sao lưu của ổ), **AMI** (đóng gói cả máy), và **EFS** (NFS do AWS vận hành). Bài này dùng cả bốn trên máy `todo-api` của Bài 13, và nói rõ khi nào dùng cái nào.

> **Trong bài này**
> - Bạn sẽ làm được: chọn loại ổ EBS theo tải và giá; tạo, gắn, format, mount một ổ dữ liệu mà máy vẫn boot được khi thiếu ổ; chuyển dữ liệu của app sang ổ mới; tăng dung lượng khi máy đang chạy; chụp snapshot và khôi phục ở AZ khác; tạo AMI riêng và chạy máy mới từ đó không cần user data; hiểu instance store; dùng EFS cho hai máy ở hai AZ; làm lại phần hạ tầng bằng Terraform.
> - Lab: 75 phút. Chi phí: khoảng **0,03 USD** (vài ổ 1–2 GiB trong một giờ, một máy `t4g.micro` thứ hai khoảng 15 phút, EFS vài KB, snapshot và AMI vài phút), cộng máy `todo-api` đang chạy từ Bài 13.
> - Đề thi SAA-C03: D2 (bền vững), D3 (hiệu năng), D4 (chi phí). Đề rất hay hỏi chọn loại ổ, snapshot sang AZ hoặc region khác, mã hoá ổ có sẵn, EBS và EFS và instance store khác nhau thế nào.

> **Thuật ngữ trong bài**
> - **EBS volume**: ổ đĩa mạng gắn vào một máy EC2. Sống độc lập với máy, tháo ra gắn sang máy khác được (cùng AZ).
> - **IOPS**: số lần đọc/ghi mỗi giây. Quan trọng với database (nhiều lần đọc ghi nhỏ).
> - **Throughput**: số MiB đọc/ghi mỗi giây. Quan trọng với file lớn, log, backup.
> - **Snapshot**: bản sao lưu của một ổ EBS tại một thời điểm, lưu ở cấp region.
> - **AMI riêng**: khuôn máy do bạn tạo từ một máy đang chạy, gồm snapshot của các ổ và cấu hình khởi động.
> - **Instance store**: ổ SSD nằm ngay trên máy chủ vật lý chạy EC2. Rất nhanh, nhưng **mất dữ liệu** khi stop máy hoặc terminate máy.
> - **EFS** (Elastic File System): ổ mạng dạng NFS, nhiều máy ở nhiều AZ mount chung.
> - **Mount target**: "cổng vào" của EFS trong một subnet, có IP private và Security Group.

#### 1. Bản đồ: dữ liệu nằm ở đâu

![Sơ đồ lưu trữ cho EC2 trong region ap-southeast-1. AZ a có máy todo-api với instance store (ổ trên chính host, mất khi stop, chỉ có ở một số loại máy), gắn ổ EBS gốc gp3 8 GiB và ổ EBS dữ liệu gp3 2 GiB cho /var/lib/todo. Giữa hai AZ là Snapshot EBS lưu ở cấp region, chỉ tính phần đã dùng (khoảng 73 MiB), lần sau chỉ chép phần thay đổi; và AMI todo-api-v3 gồm snapshot ổ gốc, snapshot ổ dữ liệu và cấu hình. Bước 1 create-snapshot từ AZ a lên region, bước 2 create-image rồi run-instances hoặc create-volume ở AZ b. AZ b có máy todo-api-b tạo từ AMI, không user data, API chạy ngay với 3 todo (bản sao lúc chụp, không đồng bộ), có ổ gốc và ổ dữ liệu tạo từ snapshot trong AMI. Bên dưới là EFS todo-efs dùng chung cho cả region, mỗi AZ một mount target (10.0.0.50 và 10.0.1.69, NFS 2049), hai máy cùng mount /mnt/efs]({{ site.baseurl }}/assets/images/post_237/storage-map.svg)

| | EBS | Instance store | EFS | S3 (Bài 23) |
|---|---|---|---|---|
| Giống trên VPS | Ổ cứng gắn thêm | Ổ NVMe gắn trong máy | Máy chủ NFS | Không có |
| Mấy máy dùng cùng lúc | **Một** (trừ io1/io2 Multi-Attach) | Một, chính máy đó | **Hàng nghìn**, nhiều AZ | Không giới hạn, qua HTTP |
| Phạm vi | **Một AZ** | Một máy chủ vật lý | Region | Region |
| Dữ liệu còn tới khi | Bạn xoá ổ | **Máy bị stop hay terminate**, hoặc host hỏng | Bạn xoá | Bạn xoá |
| Chọn dung lượng trước? | Có, trả tiền theo dung lượng đặt | Đi theo loại máy | Không, trả theo dung lượng dùng | Không |
| Giá lưu trữ (Singapore) | gp3: 0,096 USD/GB-tháng | Gộp trong giá máy | Standard: 0,36 USD/GB-tháng | Bài 23 |
| Dùng cho | Ổ gốc, database tự chạy, dữ liệu một máy | Cache, file tạm, dữ liệu đã có bản sao ở nơi khác | Thư mục chung: upload, CMS, file cấu hình chung | File tĩnh, backup, data lake |

Có ba câu hỏi giúp chọn đúng. Thứ nhất, **bao nhiêu máy cần đọc ghi cùng lúc**: một máy thì dùng EBS, nhiều máy thì dùng EFS. Thứ hai, **mất dữ liệu có sao không**: nếu không sao thì instance store là lựa chọn được. Thứ ba, **truy cập theo kiểu file hay kiểu object qua HTTP**: kiểu object thì dùng S3.

#### 2. Các loại ổ EBS và giá

![Danh sách Volume type trong form Create volume: General Purpose SSD (gp3) đang chọn, General Purpose Adaptive SSD (gp3a), General Purpose SSD (gp2), Provisioned IOPS SSD (io1), Provisioned IOPS SSD (io2), Provisioned IOPS Adaptive SSD (io2a), Cold HDD (sc1), Throughput Optimized HDD (st1), Magnetic (standard)]({{ site.baseurl }}/assets/images/post_237/console-02-volume-types.jpg)

Giá lấy từ AWS Pricing API, region Singapore:

| Loại | Ổ gì | Giá lưu trữ (USD/GB-tháng) | Hiệu năng | Dùng khi |
|---|---|---|---|---|
| **gp3** | SSD | 0,096 | **3.000 IOPS và 125 MiB/s miễn phí ở mọi dung lượng**. Mua thêm: 0,006 USD/IOPS-tháng, 0,048 USD mỗi MiB/s-tháng | **Mặc định cho mọi thứ**: ổ gốc, web, database vừa và nhỏ |
| gp2 | SSD | 0,12 | IOPS theo dung lượng: 3 IOPS/GiB (100 GiB = 300 IOPS, có burst tới 3.000 khi ổ dưới 1 TiB) | Hệ thống cũ. Đổi sang gp3: rẻ hơn 20% và nhanh hơn ở ổ nhỏ |
| **io2** (Block Express) | SSD | 0,138, cộng 0,072 USD/IOPS-tháng | Tự đặt IOPS, rất cao và ổn định; bền 99,999% | Database lớn cần độ trễ thấp ổn định. Hỗ trợ **Multi-Attach** |
| io1 | SSD | | Như io2 nhưng thế hệ trước | Hệ thống cũ, nên chuyển sang io2 |
| **st1** | HDD | 0,054 | Tối ưu **throughput** đọc tuần tự | Log, big data, ETL. **Không làm ổ gốc được** |
| **sc1** | HDD | 0,018 | Chậm nhất | Dữ liệu lạnh, ít đọc. **Không làm ổ gốc được** |
| standard | HDD đời cũ | | | Không dùng cho hệ thống mới |

Console hiện còn hai loại mới *gp3a* và *io2a* (Adaptive). Bài này không dùng chúng; đề SAA-C03 cũng chưa hỏi.

Hai ví dụ tính tiền cho dễ hình dung:

- Ổ gp3 100 GiB, để mặc định: 100 × 0,096 = **9,6 USD/tháng**, có sẵn 3.000 IOPS. Ổ gp2 cùng cỡ: 12 USD/tháng và chỉ có 300 IOPS nền.
- Database cần 10.000 IOPS trên ổ gp3 200 GiB: 200 × 0,096 + (10.000 − 3.000) × 0,006 = 19,2 + 42 = **61,2 USD/tháng**.

EBS tính tiền theo **dung lượng bạn đặt**, không phải dung lượng đã dùng. Ổ 100 GiB chứa 1 GiB vẫn trả 100 GiB. Vì vậy hãy bắt đầu nhỏ: tăng dung lượng thì dễ (mục 4.5), **giảm thì không được**.

#### 3. Lab bằng console: tạo và gắn một ổ

**EC2 → Elastic Block Store → Volumes → Create volume**:

![Form Create volume, phần Volume settings: Volume type General Purpose SSD (gp3), Size 1 GiB (min 1, max 65536 GiB), IOPS 3000 (min 3000, max 80000), Throughput 125 MiB/s (min 125, max 2000, baseline 125)]({{ site.baseurl }}/assets/images/post_237/console-01-create-volume-1.jpg)

![Phần tiếp theo: Availability Zone apse1-az1 (ap-southeast-1a), Snapshot ID Don't create volume from a snapshot, Multi Availability Zone setup (mới, tuỳ chọn) với ô Add Multi-AZ configuration và ghi chú tốn thêm tiền, TRIM (mới) với ô Enable TRIM On Attach]({{ site.baseurl }}/assets/images/post_237/console-03-create-volume-2.jpg)

![Phần Encryption: tick Encrypt this volume, KMS key (default) aws/ebs, mô tả Default key that protects my EBS volumes when no other key is defined, KMS key owner (đã che), KMS key ID và ARN; ghi chú ổ tạo từ snapshot mã hoá sẽ tự mã hoá]({{ site.baseurl }}/assets/images/post_237/console-04-encryption.jpg)

![Phần Tags: Name = todo-data-console, Project = aws-lab; Snapshot summary nhắc Data Lifecycle Manager; nút Cancel và Create volume]({{ site.baseurl }}/assets/images/post_237/console-05-tags-create.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Volume type** | Loại ổ (mục 2) | `gp3` | io2 cho database cần IOPS cao ổn định; st1/sc1 cho dữ liệu lớn đọc tuần tự |
| **Size** | Dung lượng GiB, 1 tới 65.536 | **1** | Đặt vừa đủ, tăng sau |
| **IOPS** | gp3: 3.000 miễn phí, mua thêm tới 80.000 (tối đa 500 IOPS cho mỗi GiB) | 3000 | Đo thấy ổ nghẽn (metric `VolumeQueueLength` cao) |
| **Throughput** | gp3: 125 MiB/s miễn phí, mua thêm tới 2.000 | 125 | Đọc ghi file lớn liên tục |
| **Availability Zone** | Ổ **chỉ gắn được vào máy cùng AZ** | `ap-southeast-1a` (AZ của `todo-api`) | Luôn chọn theo AZ của máy |
| **Snapshot ID** | Tạo ổ từ một snapshot có sẵn (mục 5) | Không | Khôi phục dữ liệu, chuyển ổ sang AZ khác |
| **Multi-AZ setup** | Tuỳ chọn mới: ghi đồng bộ sang một AZ dự phòng (theo console: RPO 0). Giá gp3 Multi-AZ là 0,192 USD/GB-tháng, gấp đôi | Không | Cần ổ chịu được mất một AZ mà không tự làm replication. Đề SAA-C03 chưa hỏi |
| **TRIM** | Tuỳ chọn mới, chỉ có lợi cho loại Adaptive (gp3a, io2a) | Không | |
| **Encrypt this volume** | Mã hoá dữ liệu trên ổ, snapshot và đường truyền giữa máy với ổ. Không chậm hơn, không tốn thêm (trừ khi dùng key KMS riêng) | **Tích chọn** | Luôn tích chọn |
| **KMS key** | Key dùng để mã hoá. `aws/ebs` là key AWS quản lý, miễn phí | `aws/ebs` | Dùng key KMS riêng (Bài 35) khi cần **chia sẻ snapshot mã hoá sang tài khoản khác**: snapshot mã hoá bằng `aws/ebs` không chia sẻ được |
| **Tags** | Nhãn | `Name`, `Project=aws-lab` | |

Bấm **Create volume**. Ổ `available` sau vài giây. Chọn ổ, mở **Actions**:

![Danh sách Volumes với todo-data-console được chọn, menu Actions mở: Modify volume, Delete volume, nhóm Attachment gồm Attach volume, Detach volume, Force detach volume, nhóm Fault tolerance gồm Create snapshot, Create snapshot lifecycle policy, Initiate failover (new), Copy volume (updated), Share volume (new), Settings. Bên dưới là chi tiết ổ: 1 GiB, gp3, Volume state Available]({{ site.baseurl }}/assets/images/post_237/console-06-volume-actions.jpg)

**Attach volume**. Ô *Instance* chỉ liệt kê máy **cùng AZ với ổ**: `todo-api` (AZ a) có mặt; máy ở AZ khác không có:

![Form Attach volume: Volume ID vol-0fc3fa0c79cb5e99d (todo-data-console), Availability Zone apse1-az1 (ap-southeast-1a), danh sách Instance chỉ có i-0030f5146dd4f458d (todo-api) (running), ghi chú Only instances in the same Availability Zone as the selected volume are displayed]({{ site.baseurl }}/assets/images/post_237/console-07-attach-same-az.jpg)

![Form Attach volume đã chọn instance todo-api và Device name /dev/sdg; ghi chú Recommended device names for Linux: /dev/xvda cho ổ gốc, /dev/sd[f-p] cho ổ dữ liệu; thông báo kernel Linux mới có thể đổi tên thiết bị thành /dev/xvdf tới /dev/xvdp]({{ site.baseurl }}/assets/images/post_237/console-08-attach-device.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Instance** | Máy để gắn, phải cùng AZ | `todo-api` | |
| **Device name** | Tên bạn đặt cho ổ khi gắn: `/dev/sdf` tới `/dev/sdp`. Trên máy Nitro (mọi loại máy mới), Linux **không dùng tên này**: ổ hiện ra là `/dev/nvme1n1`, `/dev/nvme2n1`... (mục 4.2) | `/dev/sdg` | Chỉ cần không trùng ổ đã gắn |

Ổ này chỉ để xem console. Lab chính ở mục 4 làm bằng CLI với ổ `todo-data`; ổ `todo-data-console` được tháo và xoá ngay:

```bash
aws ec2 detach-volume --volume-id vol-0fc3fa0c79cb5e99d --query State --output text
aws ec2 wait volume-available --volume-ids vol-0fc3fa0c79cb5e99d
aws ec2 delete-volume --volume-id vol-0fc3fa0c79cb5e99d
```

```
detaching
```

#### 4. Lab bằng CLI: chuyển dữ liệu của app sang ổ riêng

Mọi lệnh trong máy chạy qua hàm `ssm_run` của Bài 13 (mục 6.2), không SSH.

```bash
export AWS_PROFILE=admin AWS_REGION=ap-southeast-1
I=$(aws ec2 describe-instances --filters Name=tag:Name,Values=todo-api Name=instance-state-name,Values=running \
  --query "Reservations[0].Instances[0].InstanceId" --output text)
```

##### 4.1. Tạo và gắn ổ

```bash
V=$(aws ec2 create-volume --availability-zone ap-southeast-1a --size 1 --volume-type gp3 --encrypted \
  --tag-specifications 'ResourceType=volume,Tags=[{Key=Name,Value=todo-data},{Key=Project,Value=aws-lab}]' \
  --query VolumeId --output text)
aws ec2 wait volume-available --volume-ids $V
aws ec2 describe-volumes --volume-ids $V --query "Volumes[0].{Id:VolumeId,Size:Size,Type:VolumeType,Iops:Iops,Throughput:Throughput,AZ:AvailabilityZone,Encrypted:Encrypted,Kms:KmsKeyId,State:State}"
aws ec2 attach-volume --volume-id $V --instance-id $I --device /dev/sdf --query "[Device,State]" --output text
aws ec2 wait volume-in-use --volume-ids $V
aws ec2 describe-volumes --volume-ids $V --query "Volumes[0].Attachments[0].[InstanceId,Device,State,DeleteOnTermination]" --output text
```

```json
{
    "Id": "vol-062cc90e5cf739317",
    "Size": 1,
    "Type": "gp3",
    "Iops": 3000,
    "Throughput": 125,
    "AZ": "ap-southeast-1a",
    "Encrypted": true,
    "Kms": "arn:aws:kms:ap-southeast-1:111122223333:key/d54a7cc1-92a2-4d11-9f92-e2c5fb57c58e",
    "State": "available"
}
```

```
/dev/sdf	attaching
i-0030f5146dd4f458d	/dev/sdf	attached	False
```

Cột cuối `False` là **DeleteOnTermination**: ổ gắn thêm mặc định **không bị xoá** khi terminate máy, khác với ổ gốc. Đúng ý muốn cho ổ dữ liệu, nhưng cũng là nguồn "ổ mồ côi" tốn tiền hay gặp nhất. Mục 10.1 chỉ cách tìm.

##### 4.2. Nhìn thấy ổ trong máy và format

```bash
ssm_run 'lsblk -o NAME,SIZE,TYPE,FSTYPE,MOUNTPOINTS,SERIAL' 'ls -l /dev/sdf' 'file -s /dev/nvme1n1'
```

```
NAME          SIZE TYPE FSTYPE MOUNTPOINTS SERIAL
nvme0n1         8G disk                    vol08884183ef34ae2b4
├─nvme0n1p1     8G part xfs    /           
└─nvme0n1p128  10M part vfat   /boot/efi   
nvme1n1         1G disk                    vol062cc90e5cf739317
lrwxrwxrwx. 1 root root 7 Dec  8 17:10 /dev/sdf -> nvme1n1
/dev/nvme1n1: data
```

- Ổ hiện ra là **`nvme1n1`**, không phải `sdf`. Cột `SERIAL` chính là **volume ID** (bỏ dấu gạch): đây là cách chắc chắn nhất để biết ổ nào là ổ nào. Amazon Linux tạo sẵn đường dẫn `/dev/sdf` trỏ tới đúng ổ cho tiện.
- `file -s` báo `data`: ổ trống, chưa có file system. **Chỉ format khi thấy `data`.** Format nhầm một ổ đã có dữ liệu là mất sạch.

```bash
ssm_run 'mkfs.xfs -L todo-data /dev/nvme1n1' 'blkid /dev/nvme1n1'
```

<details markdown="1">
<summary>Output</summary>

```
meta-data=/dev/nvme1n1           isize=512    agcount=8, agsize=32768 blks
         =                       sectsz=512   attr=2, projid32bit=1
         =                       crc=1        finobt=1, sparse=1, rmapbt=0
         =                       reflink=1    bigtime=1 inobtcount=1 nrext64=0
         =                       exchange=0  
data     =                       bsize=4096   blocks=262144, imaxpct=25
         =                       sunit=1      swidth=1 blks
naming   =version 2              bsize=4096   ascii-ci=0, ftype=1, parent=0
log      =internal log           bsize=4096   blocks=16384, version=2
         =                       sectsz=512   sunit=1 blks, lazy-count=1
realtime =none                   extsz=4096   blocks=0, rtextents=0
/dev/nvme1n1: LABEL="todo-data" UUID="b49c0647-0066-4b9c-b407-6d00bf0986ef" BLOCK_SIZE="512" TYPE="xfs"
```
</details>

XFS là file system mặc định của Amazon Linux. Ghi nhớ **UUID**: lát nữa dùng nó trong `/etc/fstab`.

##### 4.3. Chuyển dữ liệu và mount tự động

```bash
ssm_run 'set -e' \
 'systemctl stop todo-api' \
 'mount /dev/nvme1n1 /mnt' \
 'cp -a /var/lib/todo/. /mnt/' \
 'umount /mnt' \
 'UUID=$(blkid -s UUID -o value /dev/nvme1n1)' \
 'echo "UUID=$UUID /var/lib/todo xfs defaults,nofail 0 2" >> /etc/fstab' \
 'systemctl daemon-reload' \
 'mount -a' \
 'mkdir -p /etc/systemd/system/todo-api.service.d' \
 'printf "[Unit]\nRequiresMountsFor=/var/lib/todo\n" > /etc/systemd/system/todo-api.service.d/data.conf' \
 'systemctl daemon-reload' \
 'systemctl start todo-api' \
 'tail -1 /etc/fstab' 'findmnt /var/lib/todo' 'ls -l /var/lib/todo' 'df -h /var/lib/todo' 'systemctl is-active todo-api'
```

```
UUID=b49c0647-0066-4b9c-b407-6d00bf0986ef /var/lib/todo xfs defaults,nofail 0 2
TARGET        SOURCE       FSTYPE OPTIONS
/var/lib/todo /dev/nvme1n1 xfs    rw,relatime,seclabel,inode64,logbufs=8,logbsize=32k,sunit=8,swidth=8,noquota
total 4
-rw-r--r--. 1 todo todo 125 Dec  8 16:53 todos.json
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    960M   40M  921M   5% /var/lib/todo
active
```

Các bước: dừng app, mount ổ mới tạm ở `/mnt`, chép dữ liệu giữ nguyên quyền (`cp -a`), rồi mount ổ mới **đè lên** `/var/lib/todo`. File cũ trên ổ gốc vẫn còn nhưng bị che đi.

Dòng `/etc/fstab`, từng phần:

| Phần | Giá trị | Vì sao |
|---|---|---|
| Nguồn | `UUID=b49c...` | **Không dùng `/dev/nvme1n1`**: thứ tự `nvme1`, `nvme2` có thể đổi sau khi gắn thêm ổ hay reboot máy. UUID nằm trong file system, đi theo ổ |
| Điểm mount | `/var/lib/todo` | Thư mục dữ liệu của app (Bài 13) |
| Tuỳ chọn | `defaults,nofail` | **`nofail`**: thiếu ổ thì máy vẫn boot tiếp. Không có nó, ổ bị tháo là máy kẹt ở emergency mode, Session Manager cũng không vào được |
| `0 2` | dump, thứ tự fsck | Ổ không phải ổ gốc thì để `2` |

`nofail` giúp máy sống, nhưng sinh ra rủi ro khác: ổ không mount được thì app vẫn chạy và **ghi vào thư mục trống trên ổ gốc**, như thể mất hết dữ liệu. File `data.conf` thêm `RequiresMountsFor=/var/lib/todo` vào service: systemd chỉ chạy app khi thư mục đó đã được mount. Thiếu ổ, máy vẫn lên, Session Manager vẫn vào được, nhưng app **không** chạy với dữ liệu rỗng. Đây là cách `systemctl edit` làm, gọi là **drop-in**: không sửa file unit gốc.

```bash
curl -s http://$IP:8000/api/todos; echo
curl -s -X POST http://$IP:8000/api/todos -H 'Content-Type: application/json' -d '{"title":"Dữ liệu trên ổ EBS riêng"}'; echo
```

```
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}]
{"id": 3, "title": "Dữ liệu trên ổ EBS riêng", "created_at": 1796749883}
```

(`$IP` là IP public của `todo-api`, như Bài 13.)

##### 4.4. Reboot: ổ có tự mount lại không

```bash
aws ec2 reboot-instances --instance-ids $I; date +%T
while curl -s -m 2 http://$IP:8000/health >/dev/null; do sleep 1; done; echo "down $(date +%T)"
until curl -s -m 3 http://$IP:8000/health >/dev/null; do sleep 2; done; echo "up $(date +%T)"
curl -s http://$IP:8000/api/todos; echo
ssm_run 'uptime -s' 'findmnt -n -o SOURCE,TARGET /var/lib/todo'
```

```
00:12:42
down 00:12:42
up 00:13:00
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}, {"id": 3, "title": "Dữ liệu trên ổ EBS riêng", "created_at": 1796749883}]
2026-12-08 17:12:54
/dev/nvme1n1 /var/lib/todo
```

18 giây sau API trả lời, đủ ba todo, `/var/lib/todo` vẫn là ổ `nvme1n1`.

##### 4.5. Tăng dung lượng khi máy đang chạy

Trên console: chọn ổ → **Actions → Modify volume**:

![Form Modify volume của todo-data-console: Volume type gp3, Size 1 GiB (max 65536), IOPS 3000 (max 80000), Throughput 125 MiB/s (max 2000)]({{ site.baseurl }}/assets/images/post_237/console-09-modify-volume.jpg)

Đổi được **loại ổ, dung lượng, IOPS, throughput**, không cần tháo ổ hay tắt máy. Bằng CLI, tăng `todo-data` từ 1 lên 2 GiB:

```bash
aws ec2 modify-volume --volume-id $V --size 2 --query "VolumeModification.[ModificationState,OriginalSize,TargetSize]" --output text
aws ec2 describe-volumes-modifications --volume-ids $V --query "VolumesModifications[0].[ModificationState,Progress]" --output text
```

```
modifying	1	2
00:13:13 modifying	0
00:13:17 optimizing	5
```

Ổ lần lượt đi qua ba trạng thái `modifying`, `optimizing` rồi `completed`. Từ lúc **`optimizing`**, dung lượng mới đã dùng được (AWS vẫn tối ưu phía sau). Nhưng mới chỉ **ổ** lớn lên, **file system** thì chưa:

```bash
ssm_run 'lsblk -o NAME,SIZE /dev/nvme1n1' 'df -h /var/lib/todo' 'xfs_growfs /var/lib/todo | tail -1' 'df -h /var/lib/todo'
```

```
NAME    SIZE
nvme1n1   2G
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    960M   40M  921M   5% /var/lib/todo
data blocks changed from 262144 to 524288
Filesystem      Size  Used Avail Use% Mounted on
/dev/nvme1n1    2.0G   47M  1.9G   3% /var/lib/todo
```

`lsblk` thấy 2G, `df` vẫn 960M cho tới khi chạy `xfs_growfs` (với ext4 là `resize2fs`). App không phải dừng lúc nào. Với **ổ gốc** có phân vùng, phải nới phân vùng trước bằng `growpart /dev/nvme0n1 1` rồi mới `xfs_growfs /`.

Thử sửa lần nữa ngay:

```bash
aws ec2 modify-volume --volume-id $V --size 3
```

```
aws: [ERROR]: An error occurred (IncorrectModificationState) when calling the ModifyVolume operation: Volume vol-062cc90e5cf739317 cannot be modified in modification state OPTIMIZING
```

Theo tài liệu AWS, sau mỗi lần sửa phải đợi **ít nhất 6 giờ** mới sửa tiếp được. Và **không giảm được dung lượng**: muốn ổ nhỏ hơn thì tạo ổ mới, chép dữ liệu sang.

#### 5. Snapshot: sao lưu và chuyển ổ sang AZ khác

![Form Create snapshot: Resource type chọn Volume (Create a snapshot from a specific volume) hoặc Instance (Create multi-volume snapshots from an instance), ô Volume ID, ô Description tối đa 255 ký tự]({{ site.baseurl }}/assets/images/post_237/console-10-create-snapshot.jpg)

| Ô | Nghĩa là gì | Chọn gì | Khi nào nên đổi |
|---|---|---|---|
| **Resource type: Volume** | Chụp một ổ | Volume | |
| **Resource type: Instance** | Chụp **mọi ổ của một máy cùng một thời điểm** (crash-consistent giữa các ổ) | | Database trải trên nhiều ổ (dữ liệu một ổ, log một ổ) |
| **Description**, **Tags** | Ghi chú, nhãn | `todo-data manual` | Gắn tag để AWS Backup / DLM chọn ổ |

Bằng CLI:

```bash
S=$(aws ec2 create-snapshot --volume-id $V --description "todo-data manual" \
  --tag-specifications 'ResourceType=snapshot,Tags=[{Key=Name,Value=todo-data-1},{Key=Project,Value=aws-lab}]' \
  --query SnapshotId --output text)
date +%T; aws ec2 wait snapshot-completed --snapshot-ids $S; date +%T
aws ec2 describe-snapshots --snapshot-ids $S --query "Snapshots[0].{Id:SnapshotId,Volume:VolumeId,VolumeSize:VolumeSize,State:State,Progress:Progress,Encrypted:Encrypted,Tier:StorageTier,Start:StartTime,Full:FullSnapshotSizeInBytes}"
```

```
00:13:32
00:14:18
```

```json
{
    "Id": "snap-0f98228aee176ebab",
    "Volume": "vol-062cc90e5cf739317",
    "VolumeSize": 2,
    "State": "completed",
    "Progress": "100%",
    "Encrypted": true,
    "Tier": "standard",
    "Start": "2026-12-08T17:13:32.582000+00:00",
    "Full": 76021760
}
```

- Ổ 2 GiB nhưng snapshot chỉ chứa **76.021.760 byte (~73 MiB)**: phần đã ghi. Bạn trả 0,05 USD/GB-tháng cho phần đó, không phải cho 2 GiB.
- Snapshot là **gia tăng** (incremental): lần chụp sau chỉ lưu những block thay đổi. Xoá một snapshot cũ không làm hỏng các snapshot mới hơn; AWS tự giữ các block chúng còn cần.
- Snapshot "đóng băng" ngay lúc bắt đầu (`Start`). App vẫn chạy và ghi tiếp trong lúc chụp. Dữ liệu ở mức **crash-consistent**: như rút điện đúng lúc đó. Với database, nên flush hoặc dùng công cụ backup của database.
- Snapshot của ổ mã hoá cũng mã hoá.

**Khôi phục sang AZ khác.** Ổ chỉ sống trong một AZ, nhưng snapshot ở cấp region. Tạo ổ mới từ snapshot ở AZ b:

```bash
VB=$(aws ec2 create-volume --snapshot-id $S --availability-zone ap-southeast-1b --volume-type gp3 \
  --tag-specifications 'ResourceType=volume,Tags=[{Key=Name,Value=todo-data-restored-b},{Key=Project,Value=aws-lab}]' \
  --query VolumeId --output text)
aws ec2 wait volume-available --volume-ids $VB
aws ec2 describe-volumes --volume-ids $VB --query "Volumes[0].{Id:VolumeId,Snapshot:SnapshotId,AZ:AvailabilityZone,Size:Size,Encrypted:Encrypted,State:State}"
aws ec2 attach-volume --volume-id $VB --instance-id $I --device /dev/sdg
```

```json
{
    "Id": "vol-05b782b32768e63d9",
    "Snapshot": "snap-0f98228aee176ebab",
    "AZ": "ap-southeast-1b",
    "Size": 2,
    "Encrypted": true,
    "State": "available"
}
```

```
aws: [ERROR]: An error occurred (InvalidVolume.ZoneMismatch) when calling the AttachVolume operation: The volume 'vol-05b782b32768e63d9' is not in the same availability zone as instance 'i-0030f5146dd4f458d'
```

Ổ mới ở AZ b, mã hoá như snapshot gốc. Lệnh gắn vào `todo-api` (AZ a) thất bại: **snapshot là cách duy nhất để chuyển một ổ EBS sang AZ khác.** Mục 6 gắn nó vào một máy ở AZ b.

Những thứ nên biết về snapshot (lab không làm, nhưng đề thi rất hay hỏi):

| Tính năng | Làm gì | Khi nào dùng |
|---|---|---|
| **Copy snapshot** sang region khác | `aws ec2 copy-snapshot --source-region ...`. Có thể mã hoá hoặc đổi key KMS khi copy | Dự phòng thảm hoạ (DR) ở region khác. **Cách duy nhất biến ổ không mã hoá thành mã hoá**: tạo snapshot, copy snapshot với `--encrypted`, rồi tạo ổ mới từ bản copy |
| **Data Lifecycle Manager** / **AWS Backup** | Chụp theo lịch, tự xoá bản cũ | Luôn dùng thay vì chụp tay. AWS Backup còn gom EBS, RDS, EFS, DynamoDB vào một chỗ |
| **Archive tier** | Chuyển snapshot sang kho rẻ: 0,0125 USD/GB-tháng thay vì 0,05. Tối thiểu 90 ngày, lấy lại mất tới 72 giờ và tốn 0,03 USD/GB | Snapshot giữ lâu để tuân thủ quy định, hiếm khi khôi phục |
| **Recycle Bin** | Snapshot bị xoá nằm trong thùng rác một thời gian theo rule, khôi phục được | Chống xoá nhầm |
| **Fast Snapshot Restore** | Ổ tạo từ snapshot thường **chậm ở lần đọc đầu** mỗi block (dữ liệu được kéo từ kho snapshot khi cần). FSR làm ổ đạt tốc độ tối đa ngay | Khôi phục database lớn cần nhanh. Tính tiền theo giờ, mỗi AZ |

#### 6. AMI riêng: đóng gói cả máy

User data của Bài 13 cài app ở **mỗi lần** tạo máy. AMI riêng (hay "golden AMI") làm việc đó **một lần**: chụp lại một máy đã cài xong, các máy sau khởi động thẳng từ đó.

**EC2 → Instances → chọn `todo-api` → Actions → Image and templates → Create image**:

![Form Create image cho instance i-0030f5146dd4f458d (todo-api): Image name tối đa 127 ký tự, không sửa được sau khi tạo; Image description; Boot mode override mặc định Default; ô Reboot instance đang tick với giải thích EC2 reboot máy để dữ liệu đứng yên khi chụp các ổ]({{ site.baseurl }}/assets/images/post_237/console-11-create-image-1.jpg)

![Phần Instance volumes: ba ổ /dev/sdg 1 GiB (ổ console vừa gắn), /dev/xvda 8 GiB (ổ gốc, không sửa được), /dev/sdf 2 GiB, mỗi ổ có cột Snapshot Create new snapshot, Size, Volume type, IOPS; nút Add volume; ghi chú EC2 tạo snapshot cho mỗi ổ ở trên; phần Tags chọn Tag image and snapshots together]({{ site.baseurl }}/assets/images/post_237/console-12-create-image-volumes.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **Image name** | Tên AMI, không đổi được | `todo-api-v3-<ngày giờ>` | Luôn kèm phiên bản và thời gian |
| **Reboot instance** | Tích chọn: EC2 tắt máy an toàn rồi mới chụp, nên dữ liệu nhất quán. Bỏ chọn (`--no-reboot`): máy không bị gián đoạn, nhưng dữ liệu chưa ghi xuống ổ có thể bị thiếu | **Tích chọn** (mặc định) | Bỏ chọn chỉ khi máy đang phục vụ và bạn chấp nhận rủi ro, hoặc đã tự `sync`/dừng app |
| **Instance volumes** | **Mọi ổ đang gắn** đều được chụp vào AMI. Bỏ được ổ không cần, hoặc thêm ổ trống | Giữ ổ gốc và `/dev/sdf` | Bỏ ổ dữ liệu nếu AMI chỉ nên chứa phần mềm |
| **Tags** | Gắn tag cho AMI và các snapshot của nó | Cùng tag | |

Ảnh chụp lúc ổ `todo-data-console` còn gắn ở `/dev/sdg`, nên form liệt kê ba ổ. Lab tạo AMI bằng CLI sau khi đã tháo ổ đó:

```bash
date +%T
AMI_TODO=$(aws ec2 create-image --instance-id $I --name "todo-api-v3-$(date +%Y%m%d-%H%M)" \
  --description "todo API v3, data on /dev/sdf" \
  --tag-specifications 'ResourceType=image,Tags=[{Key=Name,Value=todo-api-v3},{Key=Project,Value=aws-lab}]' \
                       'ResourceType=snapshot,Tags=[{Key=Name,Value=todo-api-v3},{Key=Project,Value=aws-lab}]' \
  --query ImageId --output text)
aws ec2 wait image-available --image-ids $AMI_TODO; date +%T
aws ec2 describe-images --image-ids $AMI_TODO --query "Images[0].{Id:ImageId,Name:Name,State:State,Arch:Architecture,Root:RootDeviceName,Public:Public,Disks:BlockDeviceMappings[].{Dev:DeviceName,Snap:Ebs.SnapshotId,Size:Ebs.VolumeSize,Type:Ebs.VolumeType,Enc:Ebs.Encrypted,DelOnTerm:Ebs.DeleteOnTermination}}"
```

<details markdown="1">
<summary>Output</summary>

```
00:14:44
00:19:18
```

```json
{
    "Id": "ami-07654b96330df9a02",
    "Name": "todo-api-v3-20261209-0014",
    "State": "available",
    "Arch": "arm64",
    "Root": "/dev/xvda",
    "Public": false,
    "Disks": [
        {
            "Dev": "/dev/xvda",
            "Snap": "snap-04366d80ba7be6083",
            "Size": 8,
            "Type": "gp3",
            "Enc": true,
            "DelOnTerm": true
        },
        {
            "Dev": "/dev/sdf",
            "Snap": "snap-00406814c1c0d5a8c",
            "Size": 2,
            "Type": "gp3",
            "Enc": true,
            "DelOnTerm": false
        }
    ]
}
```
</details>

- Mất khoảng **4,5 phút** (máy reboot một lần trong lúc đó). AMI chỉ là **cấu hình + các snapshot**: mỗi ổ một snapshot.
- `"Public": false`: chỉ tài khoản bạn thấy. Chia sẻ cho tài khoản khác bằng `modify-image-attribute`. AMI thuộc **một region**; dùng ở region khác thì `copy-image`.
- `/dev/sdf` có `DelOnTerm: false`, đúng như ổ gốc: máy tạo từ AMI này sẽ để lại ổ dữ liệu khi terminate. Lab ghi đè lúc tạo máy.

Tạo máy mới ở **AZ b** từ AMI, **không có user data**:

```bash
PUB_B=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-b --query "Subnets[0].SubnetId" --output text)
SG=$(aws ec2 describe-security-groups --filters Name=group-name,Values=todo-api-sg --query "SecurityGroups[0].GroupId" --output text)
IB=$(aws ec2 run-instances --image-id $AMI_TODO --instance-type t4g.micro \
  --subnet-id $PUB_B --security-group-ids $SG \
  --iam-instance-profile Name=todo-api-ec2 \
  --block-device-mappings 'DeviceName=/dev/sdf,Ebs={DeleteOnTermination=true}' \
  --metadata-options HttpTokens=required \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=todo-api-b},{Key=Project,Value=aws-lab}]' \
                       'ResourceType=volume,Tags=[{Key=Name,Value=todo-api-b},{Key=Project,Value=aws-lab}]' \
  --query "Instances[0].InstanceId" --output text)
date +%T; aws ec2 wait instance-running --instance-ids $IB
IPB=$(aws ec2 describe-instances --instance-ids $IB --query "Reservations[0].Instances[0].PublicIpAddress" --output text)
until curl -s -m 3 http://$IPB:8000/health >/dev/null; do sleep 3; done; date +%T
curl -s http://$IPB:8000/api/info; echo
curl -s http://$IPB:8000/api/todos; echo
```

```
00:19:29
00:19:58
{"version": "v3", "host": "ip-10-0-1-216.ap-southeast-1.compute.internal"}
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}, {"id": 3, "title": "Dữ liệu trên ổ EBS riêng", "created_at": 1796749883}]
```

**29 giây** từ lúc tạo tới lúc API trả lời, không cài gì: máy mới (host `ip-10-0-1-216`, AZ b) có sẵn app `v3`, service systemd, dòng fstab, và **bản sao** ba todo. Chữ "bản sao" quan trọng: từ giờ hai máy ghi hai file riêng, không đồng bộ. Mục 8 giải quyết bằng EFS.

| | User data (Bài 13) | AMI riêng |
|---|---|---|
| Thời gian khởi động | Chậm hơn, cài mỗi lần (cài gói có thể mất vài phút) | Nhanh: mọi thứ có sẵn |
| Đổi phiên bản | Sửa script | Tạo AMI mới (thường bằng pipeline: Packer, EC2 Image Builder) |
| Phụ thuộc bên ngoài lúc boot | Có (kho gói, mạng) | Không |
| Hay dùng cùng | | Auto Scaling (Bài 18): scale nhanh khi tải tăng đột ngột |

Thực tế thường kết hợp: AMI chứa hệ điều hành, gói, agent; user data chỉ làm việc nhỏ lúc boot (lấy cấu hình theo môi trường).

**Bẫy UUID trùng.** Gắn ổ `VB` (khôi phục từ snapshot ở mục 5) vào máy mới, rồi thử mount:

```bash
aws ec2 attach-volume --volume-id $VB --instance-id $IB --device /dev/sdg --query State --output text
I=$IB ssm_run 'lsblk -o NAME,SIZE,MOUNTPOINTS,SERIAL' 'blkid -s UUID -o value /dev/nvme1n1 /dev/nvme2n1' \
  'mkdir -p /mnt/restored' 'mount /dev/nvme2n1 /mnt/restored 2>&1; echo "exit=$?"' \
  'dmesg | grep -i "duplicate\|uuid" | tail -1' \
  'mount -o ro,nouuid /dev/nvme2n1 /mnt/restored && cat /mnt/restored/todos.json; echo' 'umount /mnt/restored'
```

```
NAME          SIZE MOUNTPOINTS   SERIAL
nvme0n1         8G               vol082592acc0f016f12
├─nvme0n1p1     8G /             
└─nvme0n1p128  10M /boot/efi     
nvme1n1         2G /var/lib/todo vol01f3d99d46e1169f1
nvme2n1         2G               vol05b782b32768e63d9
b49c0647-0066-4b9c-b407-6d00bf0986ef
b49c0647-0066-4b9c-b407-6d00bf0986ef
mount: /mnt/restored: wrong fs type, bad option, bad superblock on /dev/nvme2n1, missing codepage or helper program, or other error.
exit=32
[   31.158994] XFS (nvme2n1): Filesystem has duplicate UUID b49c0647-0066-4b9c-b407-6d00bf0986ef - can't mount
[{"id": 1, "title": "Học EC2", "created_at": 1796748814}, {"id": 2, "title": "Viết user data", "created_at": 1796748814}, {"id": 3, "title": "Dữ liệu trên ổ EBS riêng", "created_at": 1796749883}]
```

(`I=$IB ssm_run ...` chạy hàm với `I` là máy mới.) Hai ổ cùng sinh ra từ một ổ gốc nên có **cùng UUID**, và XFS từ chối mount ổ thứ hai. Thông báo lỗi của `mount` không nói gì về UUID; phải xem `dmesg`. Muốn đọc ổ thì mount với `nouuid` (thêm `ro` cho an toàn). Muốn dùng lâu dài thì đổi UUID: `xfs_admin -U generate /dev/nvme2n1`. Đây là tình huống rất hay gặp khi gắn ổ khôi phục vào chính máy đang chạy ổ gốc để lấy lại một file bị xoá.

#### 7. Instance store: nhanh nhưng mất khi tắt

Loại máy có chữ `d` (Bài 12, mục 2.1) đi kèm ổ NVMe nằm ngay trên máy chủ vật lý:

```bash
aws ec2 describe-instance-types --instance-types t4g.micro m7g.large m7gd.large c7gd.large i4g.large \
  --query "sort_by(InstanceTypes,&InstanceType)[].[InstanceType,InstanceStorageSupported,InstanceStorageInfo.TotalSizeInGB,InstanceStorageInfo.Disks[0].Type,InstanceStorageInfo.NvmeSupport,EbsInfo.EbsOptimizedInfo.BaselineThroughputInMBps]" --output table
```

```
+------------+--------+-------+-------+------------+----------+
|  c7gd.large|  True  |  118  |  ssd  |  required  |  78.75   |
|  i4g.large |  True  |  468  |  ssd  |  required  |  78.125  |
|  m7g.large |  False |  None |  None |  None      |  78.75   |
|  m7gd.large|  True  |  118  |  ssd  |  required  |  78.75   |
|  t4g.micro |  False |  None |  None |  None      |  10.875  |
+------------+--------+-------+-------+------------+----------+
```

Cột cuối là **băng thông tới EBS** (MB/s) của loại máy: `t4g.micro` chỉ khoảng 11 MB/s nền dù ổ gp3 cho 125 MiB/s. Ổ nhanh trên máy nhỏ vẫn bị máy giới hạn.

Giá theo giờ (Pricing API, Singapore, Linux): `m7g.large` **0,102 USD**, `m7gd.large` (thêm 118 GB NVMe) **0,1332 USD**, `i4g.large` (468 GB, họ tối ưu lưu trữ) **0,18513 USD**.

| | EBS | Instance store |
|---|---|---|
| Tốc độ | Qua mạng, tốt | Gắn trực tiếp, **rất cao**, độ trễ rất thấp |
| Khi stop máy, hibernate hay terminate máy | Giữ | **Mất** |
| Khi máy chủ vật lý hỏng | Giữ | **Mất** |
| Khi reboot máy | Giữ | Giữ |
| Snapshot | Có | **Không** |
| Đổi dung lượng | Được | Không, đi theo loại máy |

Chỉ đặt lên instance store những gì **mất cũng không sao**: cache, file tạm, buffer, hoặc dữ liệu đã nhân bản sang máy khác (Cassandra, Kafka nhiều bản sao). Lab không tạo máy có instance store.

#### 8. EFS: một thư mục cho nhiều máy

##### 8.1. Trên console

**EFS → Create file system**. Hộp thoại nhanh tạo với cấu hình đề xuất:

![Hộp thoại Create file system: Name (tuỳ chọn), Virtual Private Cloud (VPC) chọn sẵn vpc-5e447139 default; Recommended settings: Throughput mode Elastic, Transition into Infrequent Access 30 ngày kể từ lần truy cập cuối, Transition into Archive 90 ngày, đều sửa được sau khi tạo; nút Cancel, Customize, Create file system]({{ site.baseurl }}/assets/images/post_237/console-13-efs-quick-create.jpg)

Hộp thoại **chọn sẵn VPC mặc định**, không phải `todo-vpc`, và gắn Security Group `default`. Bấm **Customize** để chọn từng thứ:

![Bước 1 File system settings: Name, File system type chọn Regional (lưu dữ liệu qua nhiều AZ) hoặc One Zone (một AZ), Automatic backups tick sẵn Enable automatic backups]({{ site.baseurl }}/assets/images/post_237/console-14-efs-settings-1.jpg)

![Lifecycle management: Transition into Infrequent Access 30 day(s) since last access, Transition into Archive 90 day(s) since last access, Transition into Standard None; Encryption tick Enable encryption of data at rest bằng key aws/elasticfilesystem]({{ site.baseurl }}/assets/images/post_237/console-15-efs-lifecycle.jpg)

![Performance settings: Throughput mode chọn Enhanced hoặc Bursting; trong Enhanced có Elastic (Recommended, tự co giãn theo tải, trả theo dữ liệu truyền) và Provisioned (tự đặt throughput)]({{ site.baseurl }}/assets/images/post_237/console-16-efs-throughput.jpg)

![Additional settings, Performance mode: General Purpose (Recommended) được chọn; Max I/O bị khoá vì file system dùng Elastic throughput chỉ hỗ trợ General Purpose]({{ site.baseurl }}/assets/images/post_237/console-17-efs-performance-mode.jpg)

![Bước 2 Network access, sau khi đổi VPC sang todo-vpc: hai mount target, ap-southeast-1a subnet-01e71865df0527b83 và ap-southeast-1b subnet-07b1cf9811eb17ed2, IP address type IPv4 only, IPv4 address tuỳ chọn, Security groups chọn sẵn sg default]({{ site.baseurl }}/assets/images/post_237/console-18-efs-mount-targets.jpg)

| Ô | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| **File system type** | *Regional*: dữ liệu lưu ở nhiều AZ, chịu được mất một AZ. *One Zone*: một AZ, rẻ hơn gần một nửa (0,192 so với 0,36 USD/GB-tháng) | Regional | One Zone cho môi trường dev, dữ liệu tạo lại được |
| **Automatic backups** | Sao lưu hằng ngày bằng AWS Backup, tính thêm tiền. Console chọn sẵn; CLI **không** bật nếu không thêm `--backup` | Không (lab) | Production: bật |
| **Lifecycle → IA / Archive** | File không ai đọc sau N ngày tự chuyển sang lớp rẻ hơn: Standard 0,36, IA khoảng 0,02–0,027, Archive 0,01 USD/GB-tháng. Đọc file ở lớp rẻ tính thêm tiền mỗi GB | 30 / 90 ngày | Dữ liệu đọc thường xuyên: tắt |
| **Transition into Standard** | Đọc một file ở IA/Archive thì chuyển nó về Standard | `AFTER_1_ACCESS` ở CLI | File thỉnh thoảng mới đọc lại: để None |
| **Encryption** | Mã hoá dữ liệu lưu trữ. **Chỉ chọn được lúc tạo** | Bật | Không bao giờ tắt |
| **Throughput mode** | *Elastic*: tự co giãn, trả theo GB đọc (0,04 USD) và ghi (0,07 USD). *Provisioned*: đặt trước MiB/s. *Bursting*: theo dung lượng lưu | Elastic | Tải đều và cao, đo được: Provisioned rẻ hơn |
| **Performance mode** | *General Purpose*: độ trễ thấp. *Max I/O*: cho hàng nghìn máy song song, độ trễ cao hơn, không đi cùng Elastic | General Purpose | Gần như không cần đổi |
| **VPC** | VPC chứa mount target | **`todo-vpc`** (console chọn sẵn VPC mặc định) | |
| **Mount targets** | Một mount target mỗi AZ, nằm trong một subnet, có IP riêng | Lab CLI chọn `todo-public-a`, `todo-public-b` (cùng subnet với máy); console gợi ý subnet private | Production: subnet private |
| **Security groups** của mount target | Ai được nói chuyện NFS (TCP **2049**) với EFS | **`todo-efs-sg`**, không phải `default` | |

Lab tạo EFS bằng CLI. Mình bấm Cancel ở console.

##### 8.2. Bằng CLI

Security Group cho EFS chỉ mở 2049 cho **những máy mang SG `todo-api-sg`** (tham chiếu SG, Bài 10), không theo IP:

```bash
VPC=$(aws ec2 describe-vpcs --filters Name=tag:Name,Values=todo-vpc --query "Vpcs[0].VpcId" --output text)
PUB_A=$(aws ec2 describe-subnets --filters Name=tag:Name,Values=todo-public-a --query "Subnets[0].SubnetId" --output text)
SGE=$(aws ec2 create-security-group --group-name todo-efs-sg --description "NFS from todo-api-sg" --vpc-id $VPC \
  --tag-specifications 'ResourceType=security-group,Tags=[{Key=Name,Value=todo-efs-sg},{Key=Project,Value=aws-lab}]' \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $SGE --ip-permissions \
  "IpProtocol=tcp,FromPort=2049,ToPort=2049,UserIdGroupPairs=[{GroupId=$SG,Description=nfs from todo api}]" \
  --query "SecurityGroupRules[].[FromPort,ReferencedGroupInfo.GroupId]" --output text

FS=$(aws efs create-file-system --encrypted --performance-mode generalPurpose --throughput-mode elastic \
  --tags Key=Name,Value=todo-efs Key=Project,Value=aws-lab --query FileSystemId --output text)
until [ "$(aws efs describe-file-systems --file-system-id $FS --query 'FileSystems[0].LifeCycleState' --output text)" = available ]; do sleep 3; done
aws efs put-lifecycle-configuration --file-system-id $FS \
  --lifecycle-policies TransitionToIA=AFTER_30_DAYS TransitionToArchive=AFTER_90_DAYS TransitionToPrimaryStorageClass=AFTER_1_ACCESS
aws efs describe-file-systems --file-system-id $FS \
  --query "FileSystems[0].{Id:FileSystemId,State:LifeCycleState,Perf:PerformanceMode,Throughput:ThroughputMode,Encrypted:Encrypted,Size:SizeInBytes.Value,MountTargets:NumberOfMountTargets}"

for SUB in $PUB_A $PUB_B; do
  aws efs create-mount-target --file-system-id $FS --subnet-id $SUB --security-groups $SGE \
    --query "[MountTargetId,AvailabilityZoneName,IpAddress,LifeCycleState]" --output text
done
```

```
2049	sg-0aaecbfefa7896dfe
```

```json
{
    "Id": "fs-0e4d88a56ed6157b3",
    "State": "available",
    "Perf": "generalPurpose",
    "Throughput": "elastic",
    "Encrypted": true,
    "Size": 6144,
    "MountTargets": 0
}
```

```
fsmt-01ff330f22c26a2ac	ap-southeast-1a	10.0.0.50	creating
fsmt-01342704d047795c2	ap-southeast-1b	10.0.1.69	creating
```

File system có ngay, nhưng **mount target mất khoảng một phút rưỡi** mới `available`. Mount trước lúc đó sẽ lỗi.

##### 8.3. Mount trên hai máy, ghi ở máy này, đọc ở máy kia

Gói `amazon-efs-utils` cung cấp kiểu mount `efs`: tự tìm mount target cùng AZ, và mã hoá đường truyền bằng TLS (`-o tls`).

```bash
for X in $I $IB; do
  I=$X ssm_run 'dnf install -y -q amazon-efs-utils >/dev/null 2>&1; rpm -q amazon-efs-utils' 'mkdir -p /mnt/efs' \
    "mount -t efs -o tls $FS:/ /mnt/efs" 'findmnt -n -o SOURCE,FSTYPE,TARGET /mnt/efs' 'df -h /mnt/efs | tail -1'
done
```

```
amazon-efs-utils-4.0.0-1.amzn2023.aarch64
127.0.0.1:/ nfs4   /mnt/efs
127.0.0.1:/     8.0E     0  8.0E   0% /mnt/efs

amazon-efs-utils-4.0.0-1.amzn2023.aarch64
127.0.0.1:/ nfs4   /mnt/efs
127.0.0.1:/     8.0E     0  8.0E   0% /mnt/efs
```

- Nguồn là `127.0.0.1:/`, không phải IP của mount target: với `tls`, NFS đi qua một tiến trình TLS chạy trong máy, tiến trình đó mới nói chuyện với EFS.
- Dung lượng **8.0E** (8 exabyte): EFS không có kích thước cố định, chỉ tính tiền phần đã lưu.

```bash
I=$I  ssm_run 'echo "ghi từ $(hostname) lúc $(date -u +%T)" >> /mnt/efs/hello.txt' 'cat /mnt/efs/hello.txt'
I=$IB ssm_run 'cat /mnt/efs/hello.txt' 'echo "ghi từ $(hostname) lúc $(date -u +%T)" >> /mnt/efs/hello.txt'
I=$I  ssm_run 'cat /mnt/efs/hello.txt' 'ls -l /mnt/efs'
```

```
ghi từ ip-10-0-0-158.ap-southeast-1.compute.internal lúc 17:23:39

ghi từ ip-10-0-0-158.ap-southeast-1.compute.internal lúc 17:23:39

ghi từ ip-10-0-0-158.ap-southeast-1.compute.internal lúc 17:23:39
ghi từ ip-10-0-1-216.ap-southeast-1.compute.internal lúc 17:23:45
total 4
-rw-r--r--. 1 root root 138 Dec  8 17:23 hello.txt
```

Máy AZ a ghi, máy AZ b đọc được và ghi thêm, máy AZ a thấy cả hai dòng. Mount tự động khi boot:

```bash
ssm_run "echo '$FS:/ /mnt/efs efs _netdev,tls,nofail 0 0' >> /etc/fstab" 'umount /mnt/efs' 'mount -a' \
  'findmnt -n -o SOURCE,FSTYPE,TARGET /mnt/efs' 'tail -2 /etc/fstab'
```

```
127.0.0.1:/ nfs4   /mnt/efs
UUID=b49c0647-0066-4b9c-b407-6d00bf0986ef /var/lib/todo xfs defaults,nofail 0 2
fs-0e4d88a56ed6157b3:/ /mnt/efs efs _netdev,tls,nofail 0 0
```

`_netdev` báo đây là ổ mạng, phải đợi mạng lên mới mount.

Vậy có nên đặt `todos.json` lên EFS cho hai máy dùng chung? **Không.** App ghi cả file JSON mỗi lần thêm todo; hai máy ghi cùng lúc sẽ đè lên nhau. EFS hợp với **file**: ảnh người dùng upload, file cấu hình chung, thư mục của CMS. Dữ liệu có cấu trúc, nhiều máy cùng ghi, là việc của **database**: DynamoDB (Bài 32) hoặc RDS (Bài 28).

EFS chỉ dùng cho **Linux** (NFS). Máy Windows cần chia sẻ file dùng **FSx for Windows File Server**; tính toán hiệu năng cao (HPC) dùng **FSx for Lustre**.

#### 9. Làm bằng Terraform

Stack `infra/storage` tạo ổ dữ liệu gắn vào máy `todo-api` (tìm bằng tag), và một EFS với mount target ở hai AZ.

<details markdown="1">
<summary><code>variables.tf</code>, <code>data.tf</code>, <code>outputs.tf</code></summary>

`variables.tf`:

```hcl
variable "region" {
  type    = string
  default = "ap-southeast-1"
}

variable "aws_profile" {
  type    = string
  default = "admin"
}

variable "data_size_gib" {
  description = "Dung lượng ổ dữ liệu, chỉ tăng được, không giảm được"
  type        = number
  default     = 1
}
```

`data.tf`:

```hcl
data "aws_vpc" "main" {
  tags = { Name = "todo-vpc" }
}

data "aws_subnet" "public" {
  for_each = toset(["todo-public-a", "todo-public-b"])
  vpc_id   = data.aws_vpc.main.id
  tags     = { Name = each.key }
}

# Máy todo-api tạo ở Bài 13 (đang chạy)
data "aws_instance" "api" {
  filter {
    name   = "tag:Name"
    values = ["todo-api"]
  }
  filter {
    name   = "instance-state-name"
    values = ["running"]
  }
}

data "aws_security_group" "api" {
  vpc_id = data.aws_vpc.main.id
  name   = "todo-api-sg"
}
```

`outputs.tf`:

```hcl
output "data_volume_id" { value = aws_ebs_volume.data.id }
output "efs_id" { value = aws_efs_file_system.shared.id }
output "efs_mount_command" {
  value = "sudo mount -t efs -o tls ${aws_efs_file_system.shared.id}:/ /mnt/efs"
}
```
</details>

`ebs.tf`:

```hcl
# Ổ phải nằm cùng AZ với máy thì mới gắn được
resource "aws_ebs_volume" "data" {
  availability_zone = data.aws_instance.api.availability_zone
  size              = var.data_size_gib
  type              = "gp3"
  iops              = 3000
  throughput        = 125
  encrypted         = true
  tags              = { Name = "todo-data-tf" }
}

resource "aws_volume_attachment" "data" {
  device_name = "/dev/sdh"
  volume_id   = aws_ebs_volume.data.id
  instance_id = data.aws_instance.api.id
}
```

`efs.tf`:

```hcl
resource "aws_security_group" "efs" {
  name        = "todo-efs-tf-sg"
  description = "NFS from todo-api-sg"
  vpc_id      = data.aws_vpc.main.id
  tags        = { Name = "todo-efs-tf-sg" }
}

# Chỉ máy mang SG todo-api-sg được nói chuyện NFS (2049) với EFS
resource "aws_vpc_security_group_ingress_rule" "nfs" {
  security_group_id            = aws_security_group.efs.id
  description                  = "nfs from todo api"
  ip_protocol                  = "tcp"
  from_port                    = 2049
  to_port                      = 2049
  referenced_security_group_id = data.aws_security_group.api.id
}

resource "aws_efs_file_system" "shared" {
  encrypted        = true
  performance_mode = "generalPurpose"
  throughput_mode  = "elastic"

  lifecycle_policy {
    transition_to_ia = "AFTER_30_DAYS"
  }
  lifecycle_policy {
    transition_to_archive = "AFTER_90_DAYS"
  }
  lifecycle_policy {
    transition_to_primary_storage_class = "AFTER_1_ACCESS"
  }

  tags = { Name = "todo-efs-tf" }
}

# Mỗi AZ một mount target, máy ở AZ nào dùng mount target của AZ đó
resource "aws_efs_mount_target" "shared" {
  for_each        = data.aws_subnet.public
  file_system_id  = aws_efs_file_system.shared.id
  subnet_id       = each.value.id
  security_groups = [aws_security_group.efs.id]
}
```

| Tham số | Nghĩa là gì | Chọn gì trong lab | Khi nào nên đổi |
|---|---|---|---|
| `availability_zone = data.aws_instance.api.availability_zone` | Lấy AZ từ chính máy, khỏi ghi tay và khỏi gắn nhầm AZ | Theo máy | |
| `aws_volume_attachment` | Gắn ổ vào máy là **một tài nguyên riêng**. Xoá nó là tháo ổ, ổ vẫn còn | `/dev/sdh` | |
| `referenced_security_group_id` | Rule cho phép theo SG nguồn thay vì dải IP | SG `todo-api-sg` | |
| `lifecycle_policy` | Mỗi khối một quy tắc chuyển lớp lưu trữ (AWS yêu cầu tách riêng) | Ba khối | |
| `for_each = data.aws_subnet.public` | Một mount target cho mỗi subnet trong map | Hai subnet public | Thêm AZ thì thêm subnet vào danh sách |

Terraform chỉ lo phần AWS. Việc format, mount, sửa fstab trong máy vẫn làm bằng `ssm_run` như mục 4, hoặc đưa vào user data / AMI.

```bash
cd infra/storage
terraform init
terraform plan -out tfplan
terraform apply tfplan
```

<details markdown="1">
<summary>Output của <code>plan</code> và <code>apply</code> (rút gọn)</summary>

```
  # aws_ebs_volume.data will be created
  # aws_efs_file_system.shared will be created
  # aws_efs_mount_target.shared["todo-public-a"] will be created
  # aws_efs_mount_target.shared["todo-public-b"] will be created
  # aws_security_group.efs will be created
  # aws_volume_attachment.data will be created
  # aws_vpc_security_group_ingress_rule.nfs will be created
Plan: 7 to add, 0 to change, 0 to destroy.
...
aws_security_group.efs: Creation complete after 2s [id=sg-01e4191404acd6f2a]
aws_vpc_security_group_ingress_rule.nfs: Creation complete after 1s [id=sgr-0cf470c3a9f3fedc8]
aws_efs_file_system.shared: Creation complete after 6s [id=fs-0e8f54bdfa0d41b62]
aws_ebs_volume.data: Creation complete after 11s [id=vol-05fcf98484f6baa4a]
aws_volume_attachment.data: Creation complete after 21s [id=vai-3512163761]
aws_efs_mount_target.shared["todo-public-a"]: Creation complete after 1m23s [id=fsmt-09bcd3d2af284e47c]
aws_efs_mount_target.shared["todo-public-b"]: Creation complete after 1m23s [id=fsmt-07add27f2718ffb94]

Apply complete! Resources: 7 added, 0 changed, 0 destroyed.

Outputs:

data_volume_id = "vol-05fcf98484f6baa4a"
efs_id = "fs-0e8f54bdfa0d41b62"
efs_mount_command = "sudo mount -t efs -o tls fs-0e8f54bdfa0d41b62:/ /mnt/efs"
```
</details>

Kiểm tra trong máy: ổ mới có mặt (serial khớp `data_volume_id`) và EFS mount được:

```bash
ssm_run 'lsblk -o NAME,SIZE,MOUNTPOINTS,SERIAL | grep -v nvme0n1p' 'mkdir -p /mnt/efs-tf' \
  "mount -t efs -o tls $(terraform output -raw efs_id):/ /mnt/efs-tf && df -h /mnt/efs-tf | tail -1" 'umount /mnt/efs-tf'
```

```
NAME          SIZE MOUNTPOINTS   SERIAL
nvme0n1         8G               vol08884183ef34ae2b4
nvme1n1         2G /var/lib/todo vol062cc90e5cf739317
nvme2n1         1G               vol05fcf98484f6baa4a
127.0.0.1:/     8.0E     0  8.0E   0% /mnt/efs-tf
```

Tăng dung lượng ổ bằng Terraform, chỉ `plan`:

```bash
terraform plan -var data_size_gib=2
```

```
  ~ update in-place
      ~ size                       = 1 -> 2
Plan: 0 to add, 1 to change, 0 to destroy.
```

**Update in-place**: Terraform gọi `ModifyVolume`, ổ và dữ liệu giữ nguyên. Sau đó vẫn phải `xfs_growfs` trong máy. Đặt số nhỏ hơn thì AWS sẽ từ chối, vì không giảm được.

```bash
terraform destroy
```

```
Destroy complete! Resources: 7 destroyed.
```

Destroy tháo ổ khỏi máy trước rồi mới xoá. Nếu ổ **đang được mount** trong máy, bước tháo sẽ treo: hãy `umount` trước.

#### 10. Kiểm tra: dữ liệu có thật sự an toàn chưa

##### 10.1. Đọc lại cấu hình

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Ổ dữ liệu đúng loại, mã hoá, đúng AZ | `aws ec2 describe-volumes --volume-ids $V --query "Volumes[0].[VolumeType,Size,Encrypted,AvailabilityZone,State]"` | `gp3`, dung lượng mong muốn, `True`, AZ của máy, `in-use` |
| Không có ổ mồ côi | `aws ec2 describe-volumes --filters Name=status,Values=available --query "Volumes[].[VolumeId,Size,CreateTime]"` | Rỗng, hoặc chỉ những ổ bạn chủ động giữ |
| Mã hoá mặc định của tài khoản | `aws ec2 get-ebs-encryption-by-default` | Tài khoản lab đang `false`. Production nên bật bằng `aws ec2 enable-ebs-encryption-by-default` (theo từng region): mọi ổ mới tự được mã hoá, kể cả khi ai đó quên tích chọn |
| fstab dùng UUID và `nofail` | `ssm_run 'cat /etc/fstab'` | `UUID=... /var/lib/todo xfs defaults,nofail` |
| App phụ thuộc mount | `ssm_run 'systemctl show -p RequiresMountsFor todo-api'` | Có `/var/lib/todo` |
| EFS chỉ mở cho SG của app | `aws ec2 describe-security-groups --group-ids $SGE --query "SecurityGroups[0].IpPermissions"` | Chỉ TCP 2049 từ `todo-api-sg`, không có `0.0.0.0/0` |

##### 10.2. Hỏi AWS

| Kiểm tra | Lệnh | Kết quả đúng |
|---|---|---|
| Ổ healthy | `aws ec2 describe-volume-status --volume-ids $V` | `VolumeStatus.Status: ok` |
| Snapshot hoàn tất | `aws ec2 describe-snapshots --snapshot-ids $S --query "Snapshots[0].[State,Progress]"` | `completed`, `100%`. Snapshot đang `pending` thì chưa dùng được |
| AMI dùng được | `aws ec2 describe-images --image-ids $AMI_TODO --query "Images[0].State"` | `available` |
| Mount target sẵn sàng | `aws efs describe-mount-targets --file-system-id $FS --query "MountTargets[].LifeCycleState"` | Tất cả `available` |

##### 10.3. Thử thật

Bản sao lưu chưa từng khôi phục thử thì chưa phải bản sao lưu. Lab đã làm cả bốn thử nghiệm:

| Thử | Cách | Kết quả đúng | Nếu sai thì nghi |
|---|---|---|---|
| Ổ dữ liệu còn nguyên sau khi reboot máy | Mục 4.4 | API lên, đủ dữ liệu, `findmnt` thấy `nvme1n1` | Dòng fstab sai; quên `daemon-reload` |
| Khôi phục từ snapshot | Mục 5 + mục 6: tạo ổ từ snapshot, mount, đọc file | Thấy đúng dữ liệu lúc chụp | Mount lỗi không rõ lý do: xem `dmesg`, thường là UUID trùng |
| Máy mới từ AMI | Mục 6 | API chạy ngay, không user data | App không lên: service chưa `enable` trước khi chụp |
| Hai máy chung EFS | Mục 8.3 | Máy này ghi, máy kia đọc được | Mount treo: SG của EFS chưa mở 2049 cho SG của máy, hoặc mount target chưa `available` |

#### Dọn tài nguyên

Giữ máy `todo-api` và ổ `todo-data` cho Bài 15. Dọn phần còn lại:

```bash
# EFS khỏi fstab và unmount trên todo-api
ssm_run 'umount /mnt/efs' "sed -i '/ efs /d' /etc/fstab" 'tail -1 /etc/fstab'
# Máy từ AMI và ổ khôi phục
aws ec2 terminate-instances --instance-ids $IB --query "TerminatingInstances[].CurrentState.Name" --output text
aws ec2 wait instance-terminated --instance-ids $IB
aws ec2 delete-volume --volume-id $VB
# AMI và các snapshot của nó, rồi snapshot thủ công
aws ec2 deregister-image --image-id $AMI_TODO --delete-associated-snapshots
aws ec2 delete-snapshot --snapshot-id $S
# EFS: xoá mount target trước, đợi hết, rồi xoá file system và SG
for MT in $(aws efs describe-mount-targets --file-system-id $FS --query "MountTargets[].MountTargetId" --output text); do
  aws efs delete-mount-target --mount-target-id $MT; done
until [ "$(aws efs describe-mount-targets --file-system-id $FS --query 'length(MountTargets)')" = 0 ]; do sleep 5; done
aws efs delete-file-system --file-system-id $FS
aws ec2 delete-security-group --group-id $SGE
```

<details markdown="1">
<summary>Output</summary>

```
UUID=b49c0647-0066-4b9c-b407-6d00bf0986ef /var/lib/todo xfs defaults,nofail 0 2

shutting-down
```

```json
{
    "Return": true,
    "DeleteSnapshotResults": [
        {
            "SnapshotId": "snap-04366d80ba7be6083",
            "ReturnCode": "success"
        },
        {
            "SnapshotId": "snap-00406814c1c0d5a8c",
            "ReturnCode": "success"
        }
    ]
}
```
</details>

`--delete-associated-snapshots` xoá luôn snapshot của AMI. Không có tuỳ chọn này (hoặc với CLI cũ), deregister AMI **để lại snapshot**, và bạn vẫn trả tiền cho chúng. Ổ `VB` phải xoá tay vì nó được gắn bằng `attach-volume` (DeleteOnTermination mặc định `False`).

Kiểm tra:

```bash
aws ec2 describe-volumes --filters Name=tag:Project,Values=aws-lab --query "Volumes[].[Tags[?Key=='Name']|[0].Value,VolumeId,State,Size]" --output text
aws ec2 describe-snapshots --owner-ids self --query "length(Snapshots)"
aws ec2 describe-images --owners self --query "length(Images)"
aws efs describe-file-systems --query "length(FileSystems)"
```

```
todo-api-root	vol-08884183ef34ae2b4	in-use	8
todo-data	vol-062cc90e5cf739317	in-use	2
0
0
0
```

Chỉ còn ổ gốc và ổ dữ liệu của `todo-api`.

| Tài nguyên | Trạng thái | Tốn tiền nếu quên? |
|---|---|---|
| Máy `todo-api-b`, ổ khôi phục, AMI, snapshot, EFS, `todo-efs-sg` | Đã xoá | Snapshot và AMI quên xoá: 0,05 USD/GB-tháng, lặng lẽ cộng dồn |
| Stack `infra/storage` | Đã `terraform destroy` | |
| Máy `todo-api`, ổ `todo-data` (2 GiB) | **Giữ** cho Bài 15 | Ổ: ~0,19 USD/tháng |

#### Tóm tắt

- **EBS** là ổ mạng gắn vào **một máy trong một AZ**. Mặc định chọn **gp3**: 3.000 IOPS và 125 MiB/s miễn phí ở mọi dung lượng, rẻ hơn gp2. io2 cho IOPS cao ổn định, st1/sc1 cho dữ liệu lớn đọc tuần tự (không làm ổ gốc được).
- Trả tiền theo **dung lượng đặt**. Tăng được khi đang chạy (`modify-volume` rồi `xfs_growfs`), không giảm được, đợi 6 giờ giữa hai lần sửa.
- Trong máy, ổ hiện ra là `nvme1n1`; cột `SERIAL` là volume ID. Mount bằng **UUID** và **`nofail`**; thêm `RequiresMountsFor` để app không chạy khi thiếu ổ.
- **Snapshot** ở cấp region, gia tăng, chỉ tính phần đã dùng; là cách chuyển ổ sang AZ khác. Copy sang region khác để DR; copy kèm `--encrypted` để mã hoá ổ cũ.
- **AMI riêng** = các snapshot + cấu hình. Máy mới khởi động trong vài chục giây, không cần cài. Ổ khôi phục từ cùng nguồn có **UUID trùng**.
- **Instance store** rất nhanh, nhưng dữ liệu mất khi stop máy hoặc khi host hỏng, nên chỉ dùng cho dữ liệu tạm.
- **EFS**: NFS cho nhiều máy, nhiều AZ, tự co giãn, trả theo dung lượng dùng (0,36 USD/GB-tháng, rẻ hơn nhiều nếu bật lifecycle). Mỗi AZ một mount target, SG mở 2049 cho SG của máy.

#### Góc ôn thi SAA

| Đề nói | Nghĩ ngay tới |
|---|---|
| "Ổ cho database, cần IOPS cao, độ trễ thấp, ổn định" | **io2** (Block Express) |
| "Ổ đa dụng, chi phí thấp, chỉnh IOPS độc lập với dung lượng" | **gp3** |
| "Đọc tuần tự dữ liệu lớn (log, ETL), rẻ" / "dữ liệu lạnh, rẻ nhất" | **st1** / **sc1** (không làm ổ boot) |
| "Nhiều máy trong cùng AZ cùng gắn một ổ block" | **io1/io2 Multi-Attach** (cần file system hỗ trợ cluster) |
| "Nhiều máy Linux ở nhiều AZ cần chung một thư mục" | **EFS** |
| "Máy Windows cần chia sẻ file SMB" / "HPC cần file system rất nhanh, nối S3" | **FSx for Windows** / **FSx for Lustre** |
| "Chuyển ổ EBS sang AZ khác" | Tạo snapshot, rồi tạo ổ mới từ snapshot ở AZ đích |
| "Sao lưu sang region khác để DR" | **Copy snapshot** / **copy AMI** sang region kia |
| "Mã hoá một ổ EBS đang không mã hoá" | Tạo snapshot, **copy snapshot có mã hoá**, tạo ổ mới từ bản copy, rồi thay ổ cũ |

| "Mọi ổ mới trong tài khoản phải được mã hoá" | **EBS encryption by default** |
| "Chia sẻ snapshot mã hoá cho tài khoản khác" | Mã hoá bằng **customer managed key**, chia sẻ cả key (không được với `aws/ebs`) |
| "Sao lưu EBS theo lịch, tự xoá bản cũ" | **Data Lifecycle Manager** hoặc **AWS Backup** |
| "Ổ tạo từ snapshot chậm ở lần đọc đầu" | **Fast Snapshot Restore** (hoặc đọc trước toàn bộ ổ) |
| "Lưu snapshot nhiều năm, chi phí thấp, hiếm khi khôi phục" | **EBS Snapshot Archive** |
| "Dữ liệu tạm cực nhanh, mất cũng được" | **Instance store** |
| "Máy mới phải khởi động thật nhanh, không cài gì lúc boot" | **AMI riêng** (golden AMI) |
| "EFS đắt vì nhiều file cũ ít ai đọc" | **Lifecycle** sang IA / Archive |

#### Câu hỏi ôn tập

**Câu 1.** Một ứng dụng chạy trên EC2 ở `ap-southeast-1a` dùng một ổ EBS gp3 cho dữ liệu. Công ty muốn chạy một máy thứ hai ở `ap-southeast-1b` với bản sao dữ liệu hiện tại. Cách làm?

- A. Detach ổ khỏi máy cũ rồi attach vào máy ở AZ b.
- B. Tạo snapshot của ổ, tạo ổ mới từ snapshot ở AZ b, gắn vào máy mới.
- C. Bật Multi-Attach cho ổ gp3.
- D. Đổi AZ của ổ bằng `modify-volume`.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Ổ EBS chỉ gắn được vào máy cùng AZ (lab gặp lỗi `InvalidVolume.ZoneMismatch`). Snapshot ở cấp region nên tạo được ổ ở AZ bất kỳ. C sai: Multi-Attach chỉ có ở io1/io2 và cũng chỉ trong một AZ. D không tồn tại.
</details>

**Câu 2.** Một công ty có hàng trăm ổ EBS không mã hoá. Họ cần mọi ổ, kể cả ổ cũ, đều được mã hoá, và ổ mới tạo sau này tự mã hoá. Hai bước nào cần làm? (Chọn hai)

- A. Bật EBS encryption by default trong mỗi region đang dùng.
- B. Dùng `modify-volume` để bật mã hoá cho ổ cũ.
- C. Với mỗi ổ cũ: tạo snapshot, copy snapshot có mã hoá, tạo ổ mới từ bản copy và thay vào.
- D. Bật mã hoá ở Security Group.
- E. Chuyển ổ sang io2, io2 luôn mã hoá.

<details markdown="1">
<summary>Đáp án</summary>

**A và C.** A đảm bảo ổ mới tự mã hoá. Ổ đã tạo không bật mã hoá tại chỗ được (B sai); cách duy nhất là đi qua snapshot và copy có mã hoá. D, E không liên quan.
</details>

**Câu 3.** Một nhóm chạy 6 máy EC2 Linux sau load balancer, trải trên 3 AZ. Người dùng upload ảnh; ảnh upload ở máy nào cũng phải xem được từ mọi máy, ngay lập tức, qua đường dẫn file. Giải pháp?

- A. Mỗi máy một ổ EBS gp3, đồng bộ bằng cron `rsync`.
- B. Một ổ io2 Multi-Attach gắn vào cả 6 máy.
- C. EFS với mount target ở mỗi AZ, mount trên cả 6 máy.
- D. Instance store trên mỗi máy.

<details markdown="1">
<summary>Đáp án</summary>

**C.** EFS là file system dùng chung, nhiều AZ, máy này ghi máy kia thấy ngay. A không tức thời và dễ xung đột. B sai vì Multi-Attach chỉ trong một AZ và cần file system cluster. D mất dữ liệu khi máy dừng, và không chia sẻ được. (S3 cũng là lựa chọn tốt cho ảnh, nhưng đề yêu cầu truy cập qua đường dẫn file.)
</details>

**Câu 4.** Một hệ thống xử lý video ghi rất nhiều file tạm trong lúc chuyển đổi định dạng. File tạm có thể tạo lại từ video gốc trên S3. Cần tốc độ đọc ghi cao nhất với chi phí thấp. Chọn gì cho thư mục tạm?

- A. EBS io2 với IOPS tối đa.
- B. Instance store của loại máy có ổ NVMe (ví dụ họ `...d`).
- C. EFS Provisioned throughput.
- D. EBS sc1.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Instance store nhanh nhất (gắn trực tiếp), không tốn thêm phí lưu trữ, và mất dữ liệu cũng không sao vì file tạo lại được. A đắt. C chậm hơn và đắt hơn cho file tạm. D chậm.
</details>

**Câu 5.** Sau khi khôi phục một ổ EBS từ snapshot để lấy lại file bị xoá, kỹ sư gắn ổ đó vào **chính máy** đang chạy ổ gốc (XFS). Lệnh `mount` báo lỗi chung chung "wrong fs type, bad option, bad superblock". Nguyên nhân có khả năng nhất và cách xử lý?

- A. Snapshot bị hỏng; phải khôi phục từ snapshot khác.
- B. Hai ổ có cùng UUID file system; mount với tuỳ chọn `nouuid` hoặc đổi UUID bằng `xfs_admin -U generate`.
- C. Ổ khôi phục chưa được format; chạy `mkfs.xfs`.
- D. Ổ đang ở AZ khác.

<details markdown="1">
<summary>Đáp án</summary>

**B.** Ổ khôi phục là bản sao từng block, kể cả UUID. XFS từ chối mount ổ thứ hai cùng UUID; `dmesg` ghi rõ "duplicate UUID". C rất nguy hiểm: format là mất đúng dữ liệu cần lấy lại. D sai vì ổ khác AZ thì đã không gắn được.
</details>

Đến đây, máy chạy được, dữ liệu có chỗ ở riêng, sao lưu được. Câu hỏi còn lại là **tiền**: trả theo giờ có phải cách duy nhất? Bài tiếp theo so sánh On-Demand, Savings Plans, Reserved Instances và **Spot** (rẻ tới vài lần nhưng có thể bị thu hồi), gắn **Elastic IP** để IP public không đổi, và xem **placement group** quyết định máy nằm gần hay xa nhau thế nào.
