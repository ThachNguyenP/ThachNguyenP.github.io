---
layout: post
title:  "310. Making api with GraphQL (Validation)."
date:   2026-09-29 12:00:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Rails]
image: assets/images/post_061/graphql.jpg
series: ruby-graphql-api
---
Ở bài trước, lỗi validate được trả về dạng <mark>["Email can't be blank"]</mark>. Với FE như vậy là chưa đủ:
- Không biết lỗi thuộc ô nhập nào, nên chỉ hiện được một danh sách lỗi chung ở đầu form.
- Không có mã lỗi, nên FE muốn xử lý riêng một lỗi nào đó (hoặc tự dịch sang ngôn ngữ khác) thì phải so sánh chuỗi.
- Lỗi đến từ model, tức là dữ liệu đã đi tới tận bước tạo record mới bị kiểm tra.

Bài này giải quyết lần lượt từng vấn đề:
1. Một format lỗi chung mà FE dễ dùng.
2. Dùng schema ép FE gửi đúng kiểu dữ liệu.
3. Validate params trước khi đụng tới model.
4. Model là lớp kiểm tra cuối cùng.
5. Custom validate và raise lỗi.

#### Format lỗi cho FE
Thay <mark>[String]</mark> bằng một type riêng:
```ruby
# app/graphql/types/user_error_type.rb

module Types
  class UserErrorType < Types::BaseObject
    graphql_name "UserError"

    field :field, String, null: true,
      description: "Tên argument bị lỗi, null nếu lỗi không thuộc field nào"
    field :code, String, null: false,
      description: "Mã lỗi, ví dụ BLANK, TOO_LONG, TAKEN"
    field :message, String, null: false
  end
end
```
- <mark>field</mark>: viết giống tên argument trong schema (<mark>name</mark>, <mark>email</mark>, <mark>age</mark>), FE dùng để gắn lỗi vào đúng ô nhập.
- <mark>code</mark>: cố định, không đổi theo ngôn ngữ. FE dựa vào nó để xử lý hoặc tự dịch.
- <mark>message</mark>: câu thông báo có sẵn, FE không cần xử lý gì thì hiện luôn câu này.

Response sẽ có dạng:
```json
{
  "data": {
    "createUser": {
      "user": null,
      "errors": [
        { "field": "name", "code": "BLANK", "message": "Name can't be blank" },
        { "field": "age", "code": "GREATER_THAN", "message": "Age must be greater than 0" }
      ]
    }
  }
}
```
Lỗi validate của Rails (<mark>ActiveModel::Errors</mark>) đã có đủ thông tin này: <mark>error.attribute</mark> là tên field, <mark>error.type</mark> là loại lỗi (<mark>:blank</mark>, <mark>:too_long</mark>...). Viết một hàm đổi sang format trên, đặt trong <mark>BaseMutation</mark> để mutation nào cũng dùng được:
```ruby
# app/graphql/mutations/base_mutation.rb

module Mutations
  class BaseMutation < GraphQL::Schema::RelayClassicMutation
    argument_class Types::BaseArgument
    field_class Types::BaseField
    input_object_class Types::BaseInputObject
    object_class Types::BaseObject

    private

    def user_errors(errors)
      errors.map do |error|
        {
          field: error.attribute == :base ? nil : error.attribute.to_s.camelize(:lower),
          code: error.type.is_a?(Symbol) ? error.type.to_s.upcase : "INVALID",
          message: error.full_message
        }
      end
    end
  end
end
```
- Lỗi gắn vào <mark>:base</mark> là lỗi chung của cả form, nên <mark>field</mark> là <mark>null</mark>.
- Nếu ở đâu đó viết <mark>errors.add(:email, "câu thông báo")</mark> thì <mark>error.type</mark> là chính câu đó chứ không phải symbol, khi đó dùng tạm <mark>INVALID</mark>. Muốn có code riêng thì truyền symbol: <mark>errors.add(:email, :blocked_domain, message: "...")</mark>.

#### Lớp 1: Ép FE gửi đúng kiểu
Schema của GraphQL là một bản hợp đồng giữa FE và BE: argument nào bắt buộc, kiểu gì. Gửi sai thì câu query bị từ chối ngay, <mark>resolve</mark> không được gọi.

Trong graphql-ruby, argument mặc định là <mark>required: true</mark>, nên <mark>argument :email, String</mark> thực chất là kiểu <mark>String!</mark>.

| Khai báo | Kiểu trong schema | Không gửi field | Gửi <mark>null</mark> |
| --- | --- | --- | --- |
| <mark>required: true</mark> (mặc định) | <mark>String!</mark> | lỗi | lỗi |
| <mark>required: false</mark> | <mark>String</mark> | được | được |
| <mark>required: :nullable</mark> | <mark>String</mark> | lỗi | được |

Kiểu số cũng được kiểm tra luôn. <mark>Int</mark> của GraphQL là số nguyên 32 bit, nên với <mark>argument :age, Integer</mark>:

| Input | Kết quả |
| --- | --- |
| <mark>age: 39</mark> | hợp lệ |
| <mark>age: "39"</mark> | lỗi: has an invalid value ("39"). Expected type 'Int'. |
| <mark>age: 3000000000</mark> | lỗi: has an invalid value (3000000000). Expected type 'Int'. |

Thử gửi input thiếu cả <mark>name</mark> lẫn <mark>email</mark>:
```json
{
  "errors": [
    {
      "message": "Argument 'name' on InputObject 'CreateUserInput' is required. Expected type String!",
      "path": ["mutation", "createUser", "input", "name"],
      "extensions": { "code": "missingRequiredInputObjectAttribute", "argumentName": "name" }
    },
    {
      "message": "Argument 'email' on InputObject 'CreateUserInput' is required. Expected type String!",
      "path": ["mutation", "createUser", "input", "email"],
      "extensions": { "code": "missingRequiredInputObjectAttribute", "argumentName": "email" }
    }
  ]
}
```
Lỗi ở lớp này nằm trong <mark>errors</mark> ở ngoài cùng, response không có <mark>data</mark>. Không sao, vì đây là lỗi **của code FE** chứ không phải của người dùng: người dùng gõ gì thì FE cũng phải gửi lên đúng kiểu. Nếu FE sinh type TypeScript từ schema (bài 11 sẽ nói), những lỗi này bị bắt ngay lúc FE build, không chờ tới lúc chạy.

Nhưng schema chỉ biết kiểu dữ liệu. <mark>String!</mark> vẫn nhận <mark>""</mark> và <mark>"   "</mark>, <mark>Int</mark> vẫn nhận <mark>-5</mark>. Phần còn lại là việc của lớp 2.

#### Lớp 2: Validate params trước khi đụng tới model
Để có ví dụ về số, thêm cột <mark>age</mark> cho user:
```sh
rails g migration AddAgeToUsers age:integer
rails db:migrate
```
Tạo một class chỉ để kiểm tra params của mutation <mark>createUser</mark>. Class này không phải model, không đọc ghi database, nhưng dùng được toàn bộ <mark>validates</mark> của Rails nhờ <mark>ActiveModel::Model</mark>:
```ruby
# app/params/create_user_params.rb

class CreateUserParams
  include ActiveModel::Model

  attr_accessor :name, :email, :age

  validates :name, presence: true, length: { minimum: 2, maximum: 50 }
  validates :email, presence: true, format: { with: URI::MailTo::EMAIL_REGEXP }, email_domain: true
  validates :age,
    numericality: { only_integer: true, greater_than: 0, less_than_or_equal_to: 150 },
    allow_nil: true
end
```
<mark>email_domain: true</mark> là một validator tự viết, sẽ nói ở phần custom validate bên dưới.

Cho <mark>BaseMutation</mark> tự chạy params class trong <mark>ready?</mark>, hàm mà graphql-ruby gọi trước <mark>resolve</mark>:
```ruby
# app/graphql/mutations/base_mutation.rb

module Mutations
  class BaseMutation < GraphQL::Schema::RelayClassicMutation
    # ...

    # khai báo params class cho mutation: params_class CreateUserParams
    def self.params_class(klass = nil)
      @params_class = klass if klass
      @params_class
    end

    def ready?(**args)
      if self.class.params_class
        params = self.class.params_class.new(args)
        return false, { errors: user_errors(params.errors) } if params.invalid?
      end

      super
    end

    private

    def user_errors(errors)
      # như ở trên
    end
  end
end
```
<mark>ready?</mark> trả về <mark>[false, hash]</mark> thì mutation dừng lại, <mark>resolve</mark> không được gọi, và <mark>hash</mark> được dùng làm kết quả. Field <mark>user</mark> không có trong hash nên là <mark>null</mark>.

Mutation chỉ cần khai báo:
```ruby
# app/graphql/mutations/create_user.rb

module Mutations
  class CreateUser < BaseMutation
    params_class CreateUserParams

    argument :name, String
    argument :email, String
    argument :age, Integer, required: false

    field :user, Types::UserType
    field :errors, [Types::UserErrorType], null: false

    def resolve(**args)
      user = User.create!(args)
      { user:, errors: [] }
    rescue ActiveRecord::RecordInvalid => e
      { user: nil, errors: user_errors(e.record.errors) }
    end
  end
end
```
Thử gửi tên toàn khoảng trắng, email sai định dạng và tuổi bằng 0:
```graphql
mutation {
  createUser(input: { name: "   ", email: "abc", age: 0 }) {
    user { id name }
    errors { field code message }
  }
}
```
```json
{
  "data": {
    "createUser": {
      "user": null,
      "errors": [
        { "field": "name", "code": "BLANK", "message": "Name can't be blank" },
        { "field": "email", "code": "INVALID", "message": "Email is invalid" },
        { "field": "age", "code": "GREATER_THAN", "message": "Age must be greater than 0" }
      ]
    }
  }
}
```
Cả 3 lỗi được trả về cùng lúc, người dùng sửa một lần là xong, và chưa có câu SQL nào được chạy.

Những kiểm tra hay dùng và <mark>code</mark> tương ứng:

| Kiểm tra | Khai báo | code |
| --- | --- | --- |
| Không để trống (kể cả toàn khoảng trắng) | <mark>presence: true</mark> | <mark>BLANK</mark> |
| Độ dài chuỗi | <mark>length: { minimum: 2, maximum: 50 }</mark> | <mark>TOO_SHORT</mark>, <mark>TOO_LONG</mark> |
| Định dạng | <mark>format: { with: URI::MailTo::EMAIL_REGEXP }</mark> | <mark>INVALID</mark> |
| Là số | <mark>numericality: true</mark> | <mark>NOT_A_NUMBER</mark> |
| Là số nguyên | <mark>numericality: { only_integer: true }</mark> | <mark>NOT_AN_INTEGER</mark> |
| Lớn hơn | <mark>numericality: { greater_than: 0 }</mark> | <mark>GREATER_THAN</mark> |
| Lớn hơn hoặc bằng | <mark>numericality: { greater_than_or_equal_to: 18 }</mark> | <mark>GREATER_THAN_OR_EQUAL_TO</mark> |
| Nhỏ hơn hoặc bằng | <mark>numericality: { less_than_or_equal_to: 150 }</mark> | <mark>LESS_THAN_OR_EQUAL_TO</mark> |
| Trong khoảng | <mark>numericality: { in: 1..150 }</mark> | <mark>IN</mark> |
| So sánh (ngày, giờ...) | <mark>comparison: { less_than: ->(_) { Date.current } }</mark> | <mark>LESS_THAN</mark> |
| Nằm trong danh sách | <mark>inclusion: { in: %w[member admin] }</mark> | <mark>INCLUSION</mark> |
| Không nằm trong danh sách | <mark>exclusion: { in: %w[admin root] }</mark> | <mark>EXCLUSION</mark> |

Thêm <mark>allow_nil: true</mark> để bỏ qua kiểm tra khi giá trị là <mark>null</mark> (field không bắt buộc), <mark>allow_blank: true</mark> để bỏ qua cả chuỗi rỗng.

Còn một cách nữa là <mark>validates:</mark> ngay trên argument của graphql-ruby, ví dụ <mark>argument :name, String, validates: { length: { maximum: 50 } }</mark>. Cách này cũng chặn được trước <mark>resolve</mark>, nhưng lỗi nằm trong <mark>errors</mark> ở ngoài cùng, không có <mark>field</mark> và <mark>code</mark>, và mỗi lần chỉ báo lỗi của một argument. Nên tôi chỉ dùng nó cho những giới hạn kỹ thuật mà người dùng bình thường không chạm tới.

#### Lớp 3: Model
Params đã được kiểm tra, nhưng model vẫn cần validate, vì:
- Dữ liệu không chỉ đến từ GraphQL, mà còn từ console, rake task, job...
- Có những kiểm tra phải hỏi database, ví dụ email đã có người dùng chưa.

```ruby
# app/models/user.rb

class User < ApplicationRecord
  has_many :posts

  normalizes :email, with: ->(email) { email.strip.downcase }

  validates :name, presence: true
  validates :email, presence: true, uniqueness: true
end
```
<mark>normalizes</mark> (có từ Rails 7.1) chạy trước validate: <mark>MESSI@example.com</mark> được lưu thành <mark>messi@example.com</mark>, nên kiểm tra trùng email không bị lọt vì khác chữ hoa chữ thường.

<mark>resolve</mark> ở trên dùng <mark>create!</mark>. Model không hợp lệ thì <mark>create!</mark> raise <mark>ActiveRecord::RecordInvalid</mark>, và <mark>rescue</mark> đổi lỗi sang cùng format với lớp 2. FE không cần biết lỗi đến từ lớp nào:
```json
{
  "data": {
    "createUser": {
      "user": null,
      "errors": [
        { "field": "email", "code": "TAKEN", "message": "Email has already been taken" }
      ]
    }
  }
}
```
<mark>uniqueness</mark> kiểm tra bằng một câu <mark>SELECT</mark> trước khi <mark>INSERT</mark>. Nếu 2 request cùng email tới cùng lúc, cả hai đều thấy email chưa có ai dùng và cùng được lưu. Muốn chắc chắn thì thêm unique index:
```ruby
class AddUniqueIndexToUsersEmail < ActiveRecord::Migration[8.1]
  def change
    add_index :users, :email, unique: true
  end
end
```
Request đến sau sẽ bị database chặn và raise <mark>ActiveRecord::RecordNotUnique</mark>. Bắt thêm lỗi này trong <mark>resolve</mark>:
```ruby
rescue ActiveRecord::RecordNotUnique
  { user: nil, errors: [{ field: "email", code: "TAKEN", message: "Email has already been taken" }] }
```

#### Custom validate
Những kiểm tra có sẵn không đủ thì tự viết. Có 3 cách, tùy lỗi thuộc về đâu.

##### Validator dùng lại được
Ví dụ không cho đăng ký bằng email tạm (mailinator, 10minutemail...). Kiểm tra này có thể dùng ở nhiều chỗ, nên viết thành một validator:
```ruby
# app/validators/email_domain_validator.rb

class EmailDomainValidator < ActiveModel::EachValidator
  BLOCKED = %w[mailinator.com 10minutemail.com].freeze

  def validate_each(record, attribute, value)
    domain = value.to_s.split("@").last
    return unless BLOCKED.include?(domain)

    record.errors.add(attribute, :blocked_domain, message: "không được dùng email của #{domain}")
  end
end
```
Tên class là <mark>EmailDomainValidator</mark> thì khai báo là <mark>email_domain: true</mark>, như trong <mark>CreateUserParams</mark> ở trên. <mark>:blocked_domain</mark> sẽ thành <mark>code</mark>:
```graphql
mutation {
  createUser(input: { name: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", email: "cr7@mailinator.com", age: 200 }) {
    user { id name }
    errors { field code message }
  }
}
```
```json
{
  "data": {
    "createUser": {
      "user": null,
      "errors": [
        { "field": "name", "code": "TOO_LONG", "message": "Name is too long (maximum is 50 characters)" },
        { "field": "email", "code": "BLOCKED_DOMAIN", "message": "Email không được dùng email của mailinator.com" },
        { "field": "age", "code": "LESS_THAN_OR_EQUAL_TO", "message": "Age must be less than or equal to 150" }
      ]
    }
  }
}
```

##### Kiểm tra liên quan tới nhiều field
<mark>updateUser</mark> mà không truyền field nào để sửa thì vô nghĩa. Kiểm tra này không thuộc về field nào, nên viết thành một method và gắn lỗi vào <mark>:base</mark>:
```ruby
# app/params/update_user_params.rb

class UpdateUserParams
  include ActiveModel::Model

  attr_accessor :id, :name, :email

  validates :name, length: { minimum: 2, maximum: 50 }, allow_nil: true
  validates :email, format: { with: URI::MailTo::EMAIL_REGEXP }, email_domain: true, allow_nil: true
  validate :at_least_one_field

  private

  def at_least_one_field
    return unless name.nil? && email.nil?

    errors.add(:base, :empty, message: "Cần truyền ít nhất một field để sửa")
  end
end
```
```ruby
# app/graphql/mutations/update_user.rb

module Mutations
  class UpdateUser < BaseMutation
    params_class UpdateUserParams

    argument :id, ID
    argument :name, String, required: false
    argument :email, String, required: false

    field :user, Types::UserType
    field :errors, [Types::UserErrorType], null: false

    def resolve(id:, **attributes)
      user = User.find(id)
      user.update!(attributes)
      { user:, errors: [] }
    rescue ActiveRecord::RecordInvalid => e
      { user: nil, errors: user_errors(e.record.errors) }
    end
  end
end
```
```json
{
  "data": {
    "updateUser": {
      "user": null,
      "errors": [
        { "field": null, "code": "EMPTY", "message": "Cần truyền ít nhất một field để sửa" }
      ]
    }
  }
}
```
Nếu client gửi <mark>name: null</mark> kèm một email hợp lệ, params vẫn qua (vì <mark>allow_nil</mark>), nhưng <mark>update!</mark> bị model chặn và raise <mark>RecordInvalid</mark>, lỗi trả về vẫn đúng format:
```json
{ "field": "name", "code": "BLANK", "message": "Name can't be blank" }
```

##### Raise lỗi không thuộc về form
Có những quy định không liên quan tới dữ liệu người dùng nhập, ví dụ gói miễn phí chỉ được tạo tối đa 1000 user. Người dùng sửa form cũng không giải quyết được, nên không đưa vào <mark>errors</mark> của mutation mà raise <mark>GraphQL::ExecutionError</mark>, kèm <mark>code</mark> trong <mark>extensions</mark>:
```ruby
# app/graphql/mutations/create_user.rb

MAX_USERS = 1000

def resolve(**args)
  if User.count >= MAX_USERS
    raise GraphQL::ExecutionError.new(
      "Đã đạt giới hạn #{MAX_USERS} user",
      extensions: { code: "USER_LIMIT_REACHED" }
    )
  end

  user = User.create!(args)
  { user:, errors: [] }
rescue ActiveRecord::RecordInvalid => e
  { user: nil, errors: user_errors(e.record.errors) }
end
```
```json
{
  "errors": [
    {
      "message": "Đã đạt giới hạn 1000 user",
      "path": ["createUser"],
      "extensions": { "code": "USER_LIMIT_REACHED" }
    }
  ],
  "data": {
    "createUser": null
  }
}
```
FE thấy <mark>USER_LIMIT_REACHED</mark> thì hiện thông báo kèm nút nâng cấp gói, thay vì hiện lỗi trên form.

#### Phía FE dùng thế nào
Ví dụ với React và react-hook-form, <mark>field</mark> trùng tên với ô nhập nên gắn lỗi rất gọn:
```ts
const { data, errors } = await createUser({ variables: { input } })

// lỗi không thuộc về form: errors ở ngoài cùng, dựa vào code
if (errors?.some((e) => e.extensions?.code === "USER_LIMIT_REACHED")) {
  showUpgradeDialog()
  return
}

for (const error of data.createUser.errors) {
  if (error.field) {
    // lỗi của từng ô nhập
    form.setError(error.field, { type: error.code, message: error.message })
  } else {
    // lỗi chung của cả form
    form.setError("root", { type: error.code, message: error.message })
  }
}
```

#### Tóm lại

| Lớp | Kiểm tra bằng | Ví dụ | Lỗi nằm ở |
| --- | --- | --- | --- |
| Schema | kiểu của argument | thiếu field, sai kiểu, quá giới hạn <mark>Int</mark> | <mark>errors</mark> ngoài cùng |
| Params | <mark>validates</mark> trong params class, chạy ở <mark>ready?</mark> | để trống, độ dài, <mark>greater_than</mark>, định dạng | <mark>errors</mark> của mutation |
| Model | <mark>validates</mark> của model, <mark>create!</mark> / <mark>update!</mark> | trùng email | <mark>errors</mark> của mutation |
| Quy định khác | raise <mark>GraphQL::ExecutionError</mark> | hết lượt, hết hạn mức | <mark>errors</mark> ngoài cùng, có <mark>code</mark> |

- Lỗi người dùng có thể tự sửa trên form: trả về trong <mark>errors</mark> của mutation, có <mark>field</mark>, <mark>code</mark>, <mark>message</mark>, trả hết một lần.
- Lỗi do code FE gửi sai: để schema chặn.
- Lỗi mà sửa form cũng không hết: raise, kèm <mark>code</mark> trong <mark>extensions</mark>.

Để code ngắn gọn, các bài sau trong series vẫn trả <mark>errors</mark> kiểu <mark>[String]</mark>. Khi làm thật thì nên dùng <mark>UserError</mark> như bài này.

Bài tiếp theo sẽ về phân trang và vấn đề N+1 query trong GraphQL.
