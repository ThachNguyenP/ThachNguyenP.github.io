---
layout: post
title:  "313. Design Pattern với Ruby (Bài 3: Factory Method)."
date:   2026-12-05 17:02:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Factory Method** tách việc *tạo object* ra khỏi việc *dùng object*. Thay vì gọi thẳng <mark>EmailChannel.new</mark> ở giữa logic, code gọi một method (method "nhà máy") và để class con, hoặc một chỗ tập trung, quyết định tạo class nào. Nhờ vậy, thêm một loại mới không phải sửa phần logic chung.

#### Vấn đề

Shop gửi thông báo khi đơn hàng thay đổi trạng thái. Ban đầu chỉ có email, rồi thêm SMS, rồi thêm Zalo. Code nhanh nhất là một cái <mark>case</mark>:

```ruby
class EmailChannel
  def send_message(to, text) = puts("Email tới #{to}: #{text}")
end

class SmsChannel
  def send_message(to, text) = puts("SMS tới #{to}: #{text}")
end

class OrderMailer
  def notify(order, via:)
    channel =
      case via
      when :email then EmailChannel.new
      when :sms then SmsChannel.new
      else raise ArgumentError, "không hỗ trợ kênh #{via}"
      end
    channel.send_message(order[:contact], "Đơn #{order[:id]} đã #{order[:status]}")
  end
end

order = { id: 42, status: "giao thành công", contact: "an@example.com" }
OrderMailer.new.notify(order, via: :email)
```
```
Email tới an@example.com: Đơn 42 đã giao thành công
```

Chạy tốt, nhưng mỗi lần thêm kênh phải mở <mark>OrderMailer</mark> ra sửa. Thường cái <mark>case</mark> đó còn bị copy sang chỗ gửi thông báo thanh toán, chỗ gửi mã OTP... Thêm kênh Zalo là phải sửa cả năm chỗ, quên một chỗ là có lỗi. Đây là vi phạm nguyên tắc **Open/Closed**: thêm tính năng mà phải sửa code cũ.

#### Ý tưởng

Đưa dòng <mark>new</mark> vào một method riêng, gọi là **factory method**. Class cha viết phần logic chung và gọi factory method mà không biết nó trả về class gì. Mỗi class con ghi đè factory method để tạo đúng loại object mình cần.

![Sơ đồ class của Factory Method]({{ site.baseurl }}/assets/images/post_313/factory-method-uml.svg)

Bốn vai:
- **Product**: interface chung của thứ được tạo ra (ở đây là "có method <mark>send_message</mark>").
- **ConcreteProduct**: các class cụ thể: <mark>EmailChannel</mark>, <mark>SmsChannel</mark>.
- **Creator**: class chứa logic chung và khai báo factory method.
- **ConcreteCreator**: class con, ghi đè factory method.

#### Cài đặt theo sách

```ruby
class OrderNotifier
  def notify(order)
    text = "Đơn #{order[:id]} đã #{order[:status]}"
    channel.send_message(recipient(order), text)
  end

  private

  # factory method: class con phải ghi đè
  def channel = raise(NotImplementedError, "#{self.class} phải định nghĩa channel")
  def recipient(order) = raise(NotImplementedError)
end

class EmailOrderNotifier < OrderNotifier
  private

  def channel = EmailChannel.new
  def recipient(order) = order[:email]
end

class SmsOrderNotifier < OrderNotifier
  private

  def channel = SmsChannel.new
  def recipient(order) = order[:phone]
end

order = { id: 42, status: "giao thành công", email: "an@example.com", phone: "0901234567" }
[EmailOrderNotifier.new, SmsOrderNotifier.new].each { |n| n.notify(order) }
```
```
Email tới an@example.com: Đơn 42 đã giao thành công
SMS tới 0901234567: Đơn 42 đã giao thành công
```

Phần logic <mark>notify</mark> (soạn nội dung, gửi) viết đúng một lần trong class cha. Thêm Zalo là thêm hai class mới, không sửa dòng nào trong code cũ:

```ruby
class ZaloChannel
  def send_message(to, text) = puts("Zalo tới #{to}: #{text}")
end

class ZaloOrderNotifier < OrderNotifier
  private

  def channel = ZaloChannel.new
  def recipient(order) = order[:phone]
end

ZaloOrderNotifier.new.notify(order)
```
```
Zalo tới 0901234567: Đơn 42 đã giao thành công
```

Để ý <mark>notify</mark> trong class cha là một **Template Method** (bài 14) dùng factory method như một bước. Hai pattern này rất hay đi cùng nhau.

#### Phiên bản Ruby: class cũng là object

Trong Java, phải tạo class con chỉ để ghi đè một method <mark>new</mark>. Trong Ruby, **class là object**, truyền được như tham số, lưu được vào Hash. Vậy "nhà máy" có thể chỉ là một Hash ánh xạ tên sang class:

```ruby
module Channels
  REGISTRY = {
    email: EmailChannel,
    sms: SmsChannel,
    zalo: ZaloChannel
  }.freeze

  def self.for(name)
    REGISTRY.fetch(name) { raise ArgumentError, "không hỗ trợ kênh #{name}" }.new
  end
end

Channels.for(:sms).send_message("0901234567", "Mã OTP: 123456")

begin
  Channels.for(:fax)
rescue ArgumentError => e
  puts e.message
end
```
```
SMS tới 0901234567: Mã OTP: 123456
không hỗ trợ kênh fax
```

Cách này hay được gọi là **Simple Factory**. GoF không tính nó là một pattern riêng, nhưng trong Ruby đây là dạng gặp nhiều nhất. Cái <mark>case</mark> không biến mất, nó được **dồn về một chỗ duy nhất** thay vì rải khắp code.

Có thể đi thêm một bước: để mỗi class tự đăng ký khi được định nghĩa, nhờ hook <mark>inherited</mark>. Thêm class mới là tự có trong registry:

```ruby
class Exporter
  @registry = {}

  class << self
    attr_reader :registry

    def inherited(subclass)
      super
      # "CsvExporter" -> :csv
      key = subclass.name.delete_suffix("Exporter").downcase.to_sym
      Exporter.registry[key] = subclass
    end

    def for(format) = registry.fetch(format).new
  end
end

class CsvExporter < Exporter
  def export(rows) = rows.map { |r| r.join(",") }.join("\n")
end

class TsvExporter < Exporter
  def export(rows) = rows.map { |r| r.join("\t") }.join("\n")
end

p Exporter.registry.keys
puts Exporter.for(:csv).export([["id", "tên"], [1, "Phở"]])
```
```
[:csv, :tsv]
id,tên
1,Phở
```

Nhược điểm của tự đăng ký: class chỉ có mặt trong registry khi file của nó **đã được load**. Với Rails ở chế độ autoload (Zeitwerk), class chưa được nhắc tới thì chưa được load, nên registry có thể thiếu trong môi trường development. Registry viết tay như <mark>Channels::REGISTRY</mark> ở trên ít "thông minh" hơn nhưng dễ đoán hơn.

#### Cẩn thận với const_get

Một cách hay thấy là đổi chuỗi thành class bằng <mark>Object.const_get</mark> hoặc <mark>constantize</mark> của Rails:

```rb
# ĐỪNG làm thế này với dữ liệu từ người dùng
klass = "#{params[:channel].camelize}Channel".constantize
klass.new
```

Nếu <mark>params[:channel]</mark> đến từ request, kẻ tấn công có thể khiến code tạo object của một class bất kỳ có tên kết thúc bằng <mark>Channel</mark>, kể cả class bạn không định cho dùng. Luôn kiểm tra với một danh sách cho phép (chính là cái Hash registry ở trên).

#### Factory trong Ruby và Rails

- **Cấu hình adapter bằng tên**: <mark>config.active_job.queue_adapter = :sidekiq</mark> được đổi thành <mark>ActiveJob::QueueAdapters::SidekiqAdapter</mark>; <mark>adapter: postgresql</mark> trong <mark>database.yml</mark> được đổi thành adapter của PostgreSQL. Đó đều là factory theo tên.
- **Single Table Inheritance**: với bảng <mark>vehicles</mark> có cột <mark>type</mark>, <mark>Vehicle.new(type: "Car")</mark> trả về một object <mark>Car</mark>, và mỗi lần đọc từ database, ActiveRecord nhìn cột <mark>type</mark> để quyết định tạo class nào.
- **Association**: <mark>user.posts.build(title: "...")</mark> là factory method: tạo <mark>Post</mark> và gắn sẵn <mark>user_id</mark>.
- **FactoryBot** trong test: tên gem nói lên tất cả. <mark>create(:user, :admin)</mark> giấu chi tiết tạo object khỏi test.

#### Factory Method, Simple Factory, Abstract Factory

| | Ai quyết định class | Hình dạng |
|---|---|---|
| Simple Factory | Một method/Hash tập trung | <mark>Channels.for(:sms)</mark> |
| Factory Method | Class con ghi đè một method | <mark>def channel = SmsChannel.new</mark> |
| Abstract Factory | Một object tạo **cả họ** object đi cùng nhau | <mark>theme.button</mark>, <mark>theme.checkbox</mark> cùng phong cách |

Abstract Factory (không có bài riêng trong series) hữu ích khi các object phải khớp nhau: ví dụ <mark>SandboxGateway</mark> tạo cả client thanh toán lẫn client hoàn tiền trỏ tới môi trường thử, <mark>LiveGateway</mark> tạo cả hai trỏ tới môi trường thật, không bao giờ lẫn.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Cùng một <mark>case</mark> chọn class xuất hiện ở nhiều chỗ | Chỉ có một loại, chưa thấy loại thứ hai |
| Thư viện/khung cho người dùng tự thêm loại mới | Tạo class con chỉ để đổi một tham số: truyền tham số là đủ |
| Cần giấu logic khởi tạo phức tạp (đọc config, chọn môi trường) | Factory gọi factory gọi factory: quá nhiều tầng |

#### Tóm tắt

- Factory Method: đưa <mark>new</mark> vào một method để class con quyết định tạo gì; logic chung viết một lần.
- Trong Ruby, class là object nên Simple Factory bằng Hash thường đủ dùng và rõ ràng hơn.
- Không tạo class từ chuỗi người dùng gửi lên nếu không có danh sách cho phép.

Bài tiếp theo: **Builder**, khi tạo một object cần quá nhiều bước và quá nhiều tham số.
