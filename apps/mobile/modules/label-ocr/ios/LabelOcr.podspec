Pod::Spec.new do |s|
  s.name           = 'LabelOcr'
  s.version        = '0.1.0'
  s.summary        = 'Reads the text in a label photo with Apple Vision'
  s.description    = 'Reads the text in a label photo on the phone with Apple Vision, line by line, with where each line is and how sure Vision is.'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.license        = 'UNLICENSED'
  s.platforms      = {
    :ios => '16.4'
  }
  s.source         = { git: '' }
  s.static_framework = true
  s.swift_version  = '5.9'

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = '**/*.{h,m,swift}'
end
