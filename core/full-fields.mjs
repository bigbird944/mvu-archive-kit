// 仅供已安装 0.9 系列全面向的旧卡校验更新路径。* 表示动态键。
export const fullFields = {
  "fields": {
    "当前场景": {
      "当前世界": "string",
      "时间": "string",
      "当前地点": "string",
      "天气": "string",
      "环境": "string",
      "战斗中": "boolean",
      "回合": "number",
      "战况": "string",
      "我方": [
        "string"
      ],
      "敌方": [
        "string"
      ],
      "温度": "string",
      "经过天数": "number",
      "世界现状": {
        "秩序": "string",
        "风气": "string",
        "民意": "string"
      }
    },
    "世界": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "概要": "string",
        "适用法则": [
          "string"
        ],
        "内容": "string",
        "冲突规模": {
          "enum": [
            "无",
            "小冲突",
            "区域战争",
            "全面战争"
          ]
        },
        "超凡浓度": {
          "enum": [
            "无",
            "低",
            "中",
            "高"
          ]
        },
        "时代背景": "string",
        "科技水平": "string",
        "社会风气": "string",
        "民意值": "number",
        "世界演化": {
          "体系信任": "number",
          "道德风气": "number",
          "秩序稳定": "number",
          "社会认知度": "string",
          "恶势力": {
            "*": {
              "*": "unknown"
            }
          },
          "时代事件": {
            "*": {
              "*": "unknown"
            }
          }
        }
      }
    },
    "世界法则": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "概要": "string",
        "内容": "string",
        "生效范围": "string",
        "影响对象": "string",
        "执行强度": "string",
        "到期": "string",
        "局部": "boolean"
      }
    },
    "主角": {
      "编号": "string",
      "名称": "string",
      "公开名号": [
        "string"
      ],
      "归属": [
        "string"
      ],
      "身份": "string",
      "状态": "string",
      "存在类型": "string",
      "种族或类别": "string",
      "生理性别": "string",
      "性别认同": "string",
      "年龄或存在时长": "string",
      "体态": {
        "*": "string"
      },
      "外貌": "string",
      "妆容": "string",
      "风格": [
        {
          "名称": "string",
          "类别": "string",
          "强度": "string",
          "说明": "string"
        }
      ],
      "特质": [
        "string"
      ],
      "等级": "number",
      "属性": {
        "*": "number"
      },
      "资源": {
        "*": {
          "当前": "number",
          "上限": "number"
        }
      },
      "防御": {
        "*": "number"
      },
      "士气": {
        "enum": [
          "昂扬",
          "振奋",
          "平静",
          "动摇",
          "溃逃"
        ]
      },
      "弱点": "string",
      "终止条件": "string",
      "当前形态": "string",
      "当前载具": "string",
      "装扮": {
        "*": "string"
      },
      "生理": {
        "*": "number"
      },
      "心情": "string",
      "心声": "string",
      "姿态与交互": "string",
      "自我认知": "string",
      "喜好": {
        "喜欢": "string",
        "讨厌": "string",
        "习惯": "string"
      },
      "经验": {
        "当前": "number",
        "升级所需": "number"
      },
      "属性点": "number"
    },
    "角色": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "私人称呼": [
          "string"
        ],
        "活跃": "boolean",
        "存在类型": "string",
        "种族或类别": "string",
        "生理性别": "string",
        "性别认同": "string",
        "性别表现": "string",
        "诞生时间": "string",
        "年龄或存在时长": "string",
        "出身": "string",
        "身份": "string",
        "职业": "string",
        "社会地位": "string",
        "关系": {
          "*": {
            "称谓": "string",
            "态度": [
              "string"
            ],
            "好感": "number",
            "信任": "number",
            "依赖": "number",
            "亲密": "number",
            "敌意": "number",
            "恐惧": "number",
            "立场": "string",
            "说明": "string",
            "最近变化": "string"
          }
        },
        "体态": {
          "*": "string"
        },
        "外貌": "string",
        "妆容": "string",
        "性格特征": [
          {
            "名称": "string",
            "类别": "string",
            "强度": "string",
            "说明": "string"
          }
        ],
        "观念": [
          {
            "名称": "string",
            "类别": "string",
            "强度": "string",
            "说明": "string"
          }
        ],
        "偏好": [
          {
            "名称": "string",
            "类别": "string",
            "强度": "string",
            "说明": "string"
          }
        ],
        "习惯": [
          {
            "名称": "string",
            "类别": "string",
            "强度": "string",
            "说明": "string"
          }
        ],
        "风格": [
          {
            "名称": "string",
            "类别": "string",
            "强度": "string",
            "说明": "string"
          }
        ],
        "亲密与性": {
          "性取向": "string",
          "亲密取向": "string",
          "性观念": "string",
          "两性观念": "string",
          "贞操观": "string",
          "性经验概况": "string",
          "偏好": [
            "string"
          ],
          "边界": [
            "string"
          ],
          "禁忌": [
            "string"
          ],
          "同意原则": "string",
          "当前亲密状态": "string"
        },
        "特异点": [
          {
            "名称": "string",
            "类型": "string",
            "描述": "string",
            "影响": [
              "string"
            ],
            "触发条件": "string",
            "可见性": "string",
            "活跃": "boolean"
          }
        ],
        "备注": "string",
        "状态": "string",
        "所在地": "string",
        "装扮": {
          "*": "string"
        },
        "特质": [
          "string"
        ],
        "等级": "number",
        "属性": {
          "*": "number"
        },
        "资源": {
          "*": {
            "当前": "number",
            "上限": "number"
          }
        },
        "防御": {
          "*": "number"
        },
        "士气": {
          "enum": [
            "昂扬",
            "振奋",
            "平静",
            "动摇",
            "溃逃"
          ]
        },
        "弱点": "string",
        "终止条件": "string",
        "当前形态": "string",
        "当前载具": "string",
        "立场": {
          "enum": [
            "同伴",
            "友好",
            "中立",
            "敌对",
            "俘虏"
          ]
        },
        "附属": {
          "来源技能": "string",
          "到期": "string",
          "维持代价": "string",
          "行动": {
            "enum": [
              "依附",
              "独立"
            ]
          },
          "消失后果": "string"
        },
        "生理": {
          "*": "number"
        },
        "心情": "string",
        "心声": "string",
        "姿态与交互": "string",
        "自我认知": "string",
        "同行状态": "string",
        "最后互动摘要": "string",
        "手机联系": {
          "星探来源": "string",
          "羁绊标签": "boolean",
          "角色类型": "string",
          "是否在场": "boolean",
          "可联系": "boolean",
          "已移除": "boolean",
          "变量冻结": "boolean",
          "冻结原因": "string",
          "冻结时间": "string",
          "最后已知位置": "string",
          "备注": "string",
          "性别": "string",
          "年龄": "string",
          "身高": "string",
          "来历": "string",
          "在线": "boolean",
          "已知": "boolean"
        }
      }
    },
    "技能": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "活跃": "boolean",
        "描述": "string",
        "定义": "string",
        "熟练度": {
          "enum": [
            "新手",
            "学徒",
            "高手",
            "专家",
            "大师"
          ]
        },
        "品质": "string",
        "类型": {
          "enum": [
            "主动",
            "被动",
            "反应"
          ]
        },
        "标签": [
          "string"
        ],
        "射程": "string",
        "范围": "string",
        "冷却": "string",
        "消耗": "string",
        "动作": {
          "enum": [
            "主要",
            "次要",
            "免费",
            "特殊"
          ]
        },
        "需维持": "boolean",
        "维持代价": "string",
        "效果": [
          "string"
        ],
        "经验": "number"
      }
    },
    "物品": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "活跃": "boolean",
        "数量": "number",
        "描述": "string",
        "状况": {
          "enum": [
            "完好",
            "磨损",
            "受损",
            "损坏"
          ]
        },
        "定义": "string",
        "容量": "string",
        "开启": {
          "enum": [
            "",
            "未开启",
            "已开启"
          ]
        },
        "品质": "string",
        "部位": "string",
        "已装备": "boolean",
        "标签": [
          "string"
        ],
        "射程": "string",
        "伤害类型": "string",
        "防御加成": {
          "*": "number"
        },
        "载量": {
          "当前": "number",
          "上限": "number",
          "单位": "string"
        },
        "可充能": "boolean",
        "兼容弹药": "string",
        "效果": [
          "string"
        ],
        "用途": "string",
        "来历": "string",
        "商品类型": "string",
        "手机短号": "string",
        "在途": "boolean"
      }
    },
    "事项": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "活跃": "boolean",
        "类型": {
          "enum": [
            "约定",
            "计划",
            "委托",
            "目标",
            "待办"
          ]
        },
        "关键对象": [
          "string"
        ],
        "触发时间": "string",
        "阶段": {
          "enum": [
            "未开始",
            "进行中",
            "已完成",
            "已失败",
            "已取消"
          ]
        },
        "进度": "string",
        "描述": "string",
        "重复": "string",
        "地点": "string",
        "提醒": "string",
        "系统任务": {
          "奖励": "number",
          "难度": "string",
          "完成依据": "string",
          "基础": "number",
          "阶段数": "number",
          "时限": "string",
          "所属": "string"
        }
      }
    },
    "地点": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "层级": {
          "enum": [
            "洲际",
            "疆域",
            "省际",
            "城市",
            "乡镇",
            "城区",
            "街道",
            "场所",
            "位置"
          ]
        },
        "描述": "string",
        "关键元素": [
          "string"
        ],
        "现状": "string"
      }
    },
    "势力": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": "string",
        "描述": "string",
        "关系": {
          "*": "string"
        },
        "现状": "string",
        "声望": "number"
      }
    },
    "据点": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": "string",
        "所在地": "string",
        "描述": "string",
        "人员": "string",
        "现状": "string",
        "完整度": {
          "当前": "number",
          "上限": "number"
        },
        "防御": {
          "*": "number"
        },
        "能源": {
          "当前": "number",
          "上限": "number"
        },
        "安全": "string",
        "入口": "string",
        "公共设施": [
          "string"
        ],
        "房间": {
          "*": "string"
        },
        "手机隐藏": "boolean"
      }
    },
    "群组": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": "string",
        "人数": "number",
        "描述": "string",
        "现状": "string",
        "编制": "number",
        "实力": "string",
        "当前指令": "string",
        "状况": {
          "enum": [
            "完好",
            "减员",
            "溃散",
            "全灭",
            "解散"
          ]
        },
        "士气": {
          "enum": [
            "昂扬",
            "振奋",
            "平静",
            "动摇",
            "溃逃"
          ]
        },
        "构成": {
          "*": "string"
        },
        "附属": {
          "来源技能": "string",
          "到期": "string",
          "维持代价": "string",
          "行动": {
            "enum": [
              "依附",
              "独立"
            ]
          },
          "消失后果": "string"
        }
      }
    },
    "载具": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "活跃": "boolean",
        "类型": "string",
        "描述": "string",
        "状况": {
          "enum": [
            "完好",
            "磨损",
            "受损",
            "损坏"
          ]
        },
        "所在地": "string",
        "完整度": {
          "当前": "number",
          "上限": "number"
        },
        "防御": {
          "*": "number"
        },
        "能源": {
          "当前": "number",
          "上限": "number"
        },
        "机动": "string",
        "驾驶要求": "string",
        "型号": "string",
        "标识": "string",
        "外观": "string",
        "内饰": "string",
        "驾驶者": "string",
        "座位": "number",
        "性能": {
          "*": "string"
        },
        "来历": "string",
        "移动状态": "string",
        "手机隐藏": "boolean"
      }
    },
    "特定名词": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "概要": "string",
        "内容": "string"
      }
    },
    "特质": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": "string",
        "概要": "string",
        "内容": "string",
        "效果": [
          "string"
        ],
        "来历": "string"
      }
    },
    "状态效果": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "活跃": "boolean",
        "类型": {
          "enum": [
            "临时",
            "成长",
            "世界"
          ]
        },
        "倾向": {
          "enum": [
            "增益",
            "减益",
            "中性"
          ]
        },
        "层数": "number",
        "来源": "string",
        "持续": "string",
        "层数上限": "number",
        "施加者": "string",
        "可见性": {
          "enum": [
            "公开",
            "隐藏"
          ]
        },
        "需专注": "boolean",
        "效果": [
          "string"
        ]
      }
    },
    "效果": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "概要": "string",
        "内容": "string",
        "附加效果": [
          "string"
        ]
      }
    },
    "形态": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": {
          "enum": [
            "变身",
            "殖装",
            "附体",
            "兽化",
            "特殊"
          ]
        },
        "概要": "string",
        "媒介": "string",
        "消耗": "string",
        "冷却": "string",
        "变化": "string",
        "附带": [
          "string"
        ],
        "内容": "string"
      }
    },
    "传闻": {
      "*": {
        "名称": "string",
        "公开名号": [
          "string"
        ],
        "归属": [
          "string"
        ],
        "类型": {
          "enum": [
            "新闻",
            "传闻",
            "怪谈"
          ]
        },
        "渠道": {
          "enum": [
            "官方",
            "民间"
          ]
        },
        "褒贬": {
          "enum": [
            "正面",
            "负面",
            "中性"
          ]
        },
        "来源": "string",
        "内容": "string",
        "可信度": {
          "enum": [
            "传闻",
            "可信",
            "已证实",
            "已证伪"
          ]
        },
        "传播范围": "string",
        "热度": {
          "enum": [
            "低",
            "中",
            "高"
          ]
        }
      }
    },
    "手机补充": {
      "角色档案版": {
        "enum": [
          2
        ]
      },
      "现金": "number",
      "存款": "number",
      "积分": "number",
      "序号": {
        "*": "number"
      },
      "常驻": {
        "*": {
          "*": "unknown"
        }
      },
      "事件批注": {
        "*": {
          "*": "unknown"
        }
      },
      "货架": {
        "*": {
          "*": "unknown"
        }
      },
      "权益": {
        "*": {
          "*": "unknown"
        }
      },
      "配方": {
        "*": {
          "*": "unknown"
        }
      },
      "雷达系统": {
        "*": {
          "*": "unknown"
        }
      },
      "流转记录": {
        "*": {
          "oneOf": [
            {
              "时间": "string",
              "操作": {
                "enum": [
                  "删除",
                  "迁移"
                ]
              },
              "物品": "string",
              "去向": "string"
            },
            {
              "时间": "string",
              "操作": {
                "enum": [
                  "幽讯转账"
                ]
              },
              "数量": "string",
              "来源": "string",
              "去向": "string",
              "结果": "string"
            }
          ]
        }
      },
      "编队": {
        "*": {
          "位置": "string",
          "分工": "string",
          "加入时间": "string"
        }
      },
      "ero_power": {
        "*": {
          "开启": {
            "enum": [
              true
            ]
          },
          "效果": "string"
        }
      }
    },
    "记事": {
      "摘要": [
        "string"
      ],
      "总结": {
        "*": {
          "名称": "string",
          "时间范围": "string",
          "内容": "string",
          "关键词": [
            "string"
          ]
        }
      },
      "大总结": {
        "*": {
          "名称": "string",
          "别称": [
            "string"
          ],
          "时间范围": "string",
          "关键对象": [
            "string"
          ],
          "关联对象": [
            "string"
          ],
          "来自": "string",
          "起因": "string",
          "经过": "string",
          "结果": "string",
          "影响": "string"
        }
      },
      "未了结": {
        "*": {
          "名称": "string",
          "起因": "string",
          "进度": "string",
          "关键点": "string",
          "关键对象": [
            "string"
          ],
          "活跃": "boolean"
        }
      },
      "经历": {
        "*": {
          "对象": "string",
          "来源": "string",
          "名称": "string",
          "世界": "string",
          "时间": "string",
          "起因": "string",
          "经过": "string",
          "结果": "string",
          "关联对象": [
            "string"
          ],
          "关联事件": [
            "string"
          ],
          "更正": "string"
        }
      }
    }
  },
  "prefixes": {
    "记事.总结": [
      "sum"
    ],
    "记事.大总结": [
      "evt"
    ],
    "记事.未了结": [
      "open"
    ],
    "记事.经历": [
      "exp"
    ],
    "世界": [
      "world"
    ],
    "世界法则": [
      "law"
    ],
    "角色": [
      "char"
    ],
    "技能": [
      "skill"
    ],
    "物品": [
      "item"
    ],
    "事项": [
      "task"
    ],
    "地点": [
      "loc",
      "cont",
      "terr",
      "prov",
      "city",
      "town",
      "area",
      "street",
      "zone"
    ],
    "势力": [
      "fac"
    ],
    "据点": [
      "base"
    ],
    "群组": [
      "grp"
    ],
    "载具": [
      "veh"
    ],
    "特定名词": [
      "term"
    ],
    "特质": [
      "trait"
    ],
    "状态效果": [
      "buff"
    ],
    "效果": [
      "eff"
    ],
    "形态": [
      "form"
    ],
    "传闻": [
      "rumor"
    ]
  },
  "phone": [
    "世界.*.民意值",
    "世界.*.世界演化",
    "世界法则.*.局部",
    "角色.*.手机联系",
    "物品.*.商品类型",
    "物品.*.手机短号",
    "物品.*.在途",
    "事项.*.系统任务",
    "据点.*.手机隐藏",
    "载具.*.移动状态",
    "载具.*.手机隐藏",
    "手机补充"
  ],
  "rules": [
    "主角.经验",
    "主角.属性点",
    "技能.*.经验",
    "势力.*.声望"
  ]
};
